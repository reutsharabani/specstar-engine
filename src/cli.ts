#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { defaultConfig, isAgentName, loadConfig, PRESETS, type Config, type Preset, type RunnerKind } from "./config.js";
import { checkOllama, ollamaTag } from "./ollama.js";
import { renderLog, renderOnce, renderStatus, runInteractive } from "./dashboard.js";
import { serve } from "./daemon.js";
import { featureRef } from "./feature.js";
import { extraCommand } from "./cli-extra.js";
import {
  approveRun,
  createFeature,
  getRun,
  initRepo,
  launchFeature,
  listRuns,
  readPrompt,
  setAgent,
  setPrompt,
  type RunState,
} from "./pipeline.js";
import { buildCliInvocation } from "./runners.js";
import { describeSandbox, dockerAvailable, probeSandbox, readDockerfile } from "./sandbox.js";
import { packageRoot, SpecstarError } from "./util.js";

interface Flags {
  repo: string;
  json: boolean;
  port?: number;
  force: boolean;
  title?: string;
  bodyFile?: string;
  supersedes?: string[];
  start: boolean;
  model?: string;
  runner?: string;
  text?: string;
  file?: string;
  help: boolean;
  once: boolean;
  sample: boolean;
  unsafeLocal: boolean;
  preset?: string;
  rewrite?: "modify" | "off";
  run?: boolean;
}

async function main(): Promise<void> {
  let flags: Flags | undefined;
  try {
    const [command, ...tail] = process.argv.slice(2);
    flags = parseFlags(tail);
    if (flags.unsafeLocal) process.env.SPECSTAR_UNSAFE_LOCAL = "1";
    const args = positional(flags);
    const repo = resolve(flags.repo);
    if (!command || command === "help" || flags.help) {
      process.stdout.write(helpText());
      return;
    }
    if (command === "version") {
      process.stdout.write(`${pkg().version}\n`);
      return;
    }
    if (await extraCommand(command, args, repo, flags, (value, human) => emit(flags as Flags, value, human))) return;
    if (command === "about") {
      await printAbout(repo);
      return;
    }
    if (command === "init") {
      const preset = parsePreset(flags.preset);
      const result = await initRepo(repo, { force: flags.force, sample: flags.sample, preset });
      emit(flags, result, result.created ? `initialized ${repo} at ${result.commit} (preset ${preset})` : `already initialized (${result.commit})`);
      if (result.created && !flags.json) await printPreflight(repo);
      return;
    }
    if (command === "serve") {
      await runServe(repo, flags.port);
      return;
    }
    if (command === "start") {
      const init = await initRepo(repo, { sample: flags.sample, preset: parsePreset(flags.preset) });
      if (init.created) process.stderr.write(`initialized ${repo}\n`);
      await runServe(repo, flags.port);
      return;
    }
    if (command === "status") {
      const runId = args[0];
      if (flags.json) {
        if (runId) {
          emit(flags, await getRun(repo, runId), "");
          return;
        }
        emit(flags, { runs: await listRuns(repo) }, "");
        return;
      }
      if (runId) {
        process.stdout.write(`${formatRun(await getRun(repo, runId))}\n`);
        return;
      }
      process.stdout.write(`${await renderStatus(repo)}\n`);
      return;
    }
    if (command === "log") {
      if (flags.json) {
        const { loadStudio } = await import("./studio.js");
        emit(flags, await loadStudio(repo), "");
        return;
      }
      process.stdout.write(`${await renderLog(repo)}\n`);
      return;
    }
    if (command === "ui" || command === "dashboard") {
      if (flags.once || !process.stdout.isTTY || !process.stdin.isTTY) {
        process.stdout.write(`${await renderOnce(repo)}\n`);
        return;
      }
      await runInteractive(repo);
      return;
    }
    if (command === "approve") {
      const run = await approveRun(repo, args[0]);
      emit(flags, run, formatRun(run));
      if (run.status === "failed") process.exitCode = 1;
      return;
    }
    if (command === "feature" && args[0] === "new") {
      const slug = args[1];
      if (!slug) throw new SpecstarError("usage: specstar feature new <slug>", "usage");
      const body = flags.bodyFile ? await readFile(flags.bodyFile, "utf8") : undefined;
      const feature = await createFeature(repo, {
        slug,
        title: flags.title,
        body,
        supersedes: flags.supersedes,
        rewrite: flags.rewrite,
      });
      if (!flags.start) {
        emit(flags, { feature }, `created ${feature.path} on ${feature.ref}`);
        return;
      }
      const run = await launchFeature(repo, feature.id, { wait: true });
      emit(flags, { feature, run }, formatRun(run));
      if (run.status === "failed") process.exitCode = 1;
      return;
    }
    if (command === "agent" && args[0] === "set") {
      const name = args[1];
      if (!name || !isAgentName(name)) throw new SpecstarError("usage: specstar agent set <sanity|implementor|tester|verifier>", "usage");
      if (!flags.model && !flags.runner) throw new SpecstarError("pass --model and/or --runner", "usage");
      const result = await setAgent(repo, name, {
        model: flags.model,
        runner: flags.runner as RunnerKind | undefined,
      });
      emit(flags, { agent: name, ...result }, `updated ${name} in ${result.commit}`);
      return;
    }
    if (command === "agent" && args[0] === "prompt") {
      const name = args[1];
      if (!name || !isAgentName(name)) throw new SpecstarError("usage: specstar agent prompt <agent>", "usage");
      const content = flags.text ?? (flags.file ? await readFile(flags.file, "utf8") : "");
      if (!content.trim()) {
        process.stdout.write(await readPrompt(repo, name));
        return;
      }
      const result = await setPrompt(repo, name, content);
      emit(flags, { agent: name, ...result }, `committed ${name} prompt ${result.commit}`);
      return;
    }
    if (command === "doctor") {
      const ok = await printPreflight(repo, true);
      if (!ok) process.exitCode = 1;
      return;
    }
    if (command === "sandbox" && args[0] === "doctor") {
      const report = await describeSandbox();
      const dockerfile = await readDockerfile();
      emit(flags, { ...report, dockerfileText: dockerfile }, formatDoctor(report, dockerfile));
      return;
    }
    if (command === "sandbox" && args[0] === "probe") {
      const result = await probeSandbox();
      emit(flags, result, result.note);
      if (result.dockerAvailable && !result.dockerExecuted && !result.localExecuted) process.exitCode = 1;
      if (!result.dockerAvailable && !result.localExecuted) process.exitCode = 1;
      if (result.localExecuted && result.echoed !== String(result.port)) process.exitCode = 1;
      if (result.dockerExecuted && result.echoed !== String(result.port)) process.exitCode = 1;
      return;
    }
    if (command === "runner" && args[0] === "argv") {
      const kind = flags.runner;
      if (kind !== "claude" && kind !== "codex" && kind !== "opencode") {
        throw new SpecstarError("usage: specstar runner argv --runner claude|codex|opencode --model <model>", "usage");
      }
      const invocation = buildCliInvocation(kind, flags.model ?? "MODEL", "PROMPT");
      emit(flags, { command: invocation.command, args: invocation.args }, [invocation.command, ...invocation.args].join(" "));
      return;
    }
    throw new SpecstarError(`unknown command '${command}'. Run specstar help.`, "usage");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (flags?.json) {
      process.stdout.write(JSON.stringify({ error: message, code: error instanceof SpecstarError ? error.code : "failed" }) + "\n");
    } else {
      process.stderr.write(`${message}\n`);
    }
    process.exitCode = 1;
  }
}

async function runServe(repo: string, portFlag: number | undefined): Promise<void> {
  const config = await loadConfig(repo);
  const daemon = await serve(repo, portFlag ?? config.port);
  process.stdout.write(`Specstar listening on ${daemon.url}\n`);
  await new Promise(() => {});
}

async function printAbout(repo: string): Promise<void> {
  try {
    const specifier = new URL("./about.js", import.meta.url).href;
    const mod = (await import(specifier)) as { renderAbout?: (repo: string) => string | Promise<string> };
    if (!mod.renderAbout) throw new Error("missing about");
    const text = await mod.renderAbout(repo);
    process.stdout.write(text.endsWith("\n") ? text : `${text}\n`);
  } catch {
    process.stderr.write("specstar about is not part of this build yet\n");
    process.exitCode = 1;
  }
}

function emit(flags: Flags, value: unknown, human: string): void {
  if (flags.json) process.stdout.write(JSON.stringify(value) + "\n");
  else process.stdout.write(human.endsWith("\n") ? human : `${human}\n`);
}

function formatRun(run: RunState): string {
  const mismatch = run.anchorMismatch
    ? run.anchorMismatch.match
      ? "anchors match"
      : `anchor mismatch implementor-only [${run.anchorMismatch.onlyImplementor.join(", ")}] tester-only [${run.anchorMismatch.onlyTester.join(", ")}]`
    : "no plan yet";
  const lines = [
    `Run ${run.id}`,
    `  Feature: ${run.featureId} ${run.slug} (${featureRef(run.featureId)})`,
    `  Status: ${run.status}  stage: ${run.stage}  round: ${run.round}  revision: ${run.revision}`,
    `  ${mismatch}`,
  ];
  if (run.mergeCommit) lines.push(`  Merge: ${run.mergeCommit}`);
  if (run.rejection) {
    const r = run.rejection;
    lines.push(`  ✗ Rejected at ${r.step}${r.risk ? ` · risk ${r.risk}` : ""}${r.dismissed ? " · dismissed" : ""}`);
    for (const item of r.failed ?? []) lines.push(`    ✗ ${item.id}: ${item.line}`);
    if (r.paths?.length) lines.push(`    ✗ forbidden: ${r.paths.join(" ")}`);
    if (!r.failed?.length && !r.paths?.length) lines.push(`    ✗ ${r.summary}`);
  } else if (run.error) lines.push(`  Error: ${run.error.code}: ${run.error.message}`);
  const open = run.specPrs.filter((item) => item.state === "open");
  for (const pr of run.specPrs) {
    lines.push(`  Spec PR ${pr.head} -> ${pr.target} risk ${pr.risk} (${pr.state})`);
  }
  if (run.status === "waiting" && open.length > 0) lines.push("  Approve to merge the spec PR and start the next cycle.");
  if (run.status === "waiting" && run.stage === "need_approval") lines.push("  Approve to run blind execution.");
  return lines.join("\n");
}

function parsePreset(value: string | undefined): Preset {
  if (value === undefined) return "ollama";
  if (!PRESETS.has(value as Preset)) throw new SpecstarError(`unknown preset '${value}' (ollama | cloud-free)`, "usage");
  return value as Preset;
}

/** One line per check; never throws. Returns false when a model will not be used. */
async function printPreflight(repo: string, verbose = false): Promise<boolean> {
  let config: Config;
  try {
    config = await loadConfig(repo);
  } catch {
    config = defaultConfig();
  }
  let ok = true;
  const out = (line: string) => process.stdout.write(`${line}\n`);
  if (verbose) out(`Docker: ${(await dockerAvailable()) ? "ok" : "MISSING (agents will not run; --unsafe-local is dev/CI only)"}`);
  const tags = new Set(Object.values(config.agents).map((a) => ollamaTag(a.model)).filter(Boolean) as string[]);
  const remote = config.remote.transport === "ssh" && config.remote.host;
  if (tags.size === 0) {
    if (verbose) out(`Models: ${[...new Set(Object.values(config.agents).map((a) => a.model))].join(", ")} (no Ollama needed)`);
    return ok;
  }
  if (remote) {
    out(`Ollama: checked on ${config.remote.host} at run time (${config.ollamaUrl} there)`);
    return ok;
  }
  for (const tag of tags) {
    const check = await checkOllama(config.ollamaUrl, tag);
    if (check.state === "ok") out(`Ollama: ok, ${tag} ready`);
    else {
      ok = false;
      out(`!! Ollama: ${check.message}.`);
      out(`!! Specstar will use the scripted runner (no real model) until you: ${check.fix}`);
      out("   Or use the cloud model: specstar init --force --preset cloud-free");
    }
  }
  return ok;
}

function formatDoctor(
  report: Awaited<ReturnType<typeof describeSandbox>>,
  dockerfile: string,
): string {
  return [
    `Docker: ${report.dockerAvailable ? "available" : "unavailable — pass --unsafe-local for dev/CI"}`,
    `Network: ${report.network}`,
    `Dockerfile: ${report.dockerfile}`,
    dockerfile.split("\n")[0],
    `Scripted: ${report.commands.scripted.join(" ")}`,
  ].join("\n");
}

function parseFlags(argv: string[]): Flags {
  const flags: Flags = {
    repo: process.cwd(),
    json: false,
    force: false,
    start: true,
    help: false,
    once: false,
    sample: true,
    unsafeLocal: false,
  };
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === "--json") flags.json = true;
    else if (token === "--force") flags.force = true;
    else if (token === "--no-start") flags.start = false;
    else if (token === "--help" || token === "-h") flags.help = true;
    else if (token === "--once") flags.once = true;
    else if (token === "--no-sample") flags.sample = false;
    else if (token === "--unsafe-local") flags.unsafeLocal = true;
    else if (token === "--run") flags.run = true;
    else if (token === "--rewrite") {
      const value = argv[++i];
      if (value !== "off" && value !== "modify") throw new SpecstarError("--rewrite takes off or modify", "usage");
      flags.rewrite = value;
    }
    else if (token === "--repo") flags.repo = argv[++i] ?? flags.repo;
    else if (token === "--port") flags.port = Number(argv[++i]);
    else if (token === "--title") flags.title = argv[++i];
    else if (token === "--body-file") flags.bodyFile = argv[++i];
    else if (token === "--supersedes") flags.supersedes = (argv[++i] ?? "").split(",").map((item) => item.trim()).filter(Boolean);
    else if (token === "--preset") flags.preset = argv[++i];
    else if (token === "--model") flags.model = argv[++i];
    else if (token === "--runner") flags.runner = argv[++i];
    else if (token === "--text") flags.text = argv[++i];
    else if (token === "--file") flags.file = argv[++i];
    else if (token.startsWith("--")) throw new SpecstarError(`unknown flag ${token}`, "usage");
    else positional.push(token);
  }
  (flags as Flags & { _: string[] })._ = positional;
  return flags;
}

function positional(flags: Flags): string[] {
  return (flags as Flags & { _: string[] })._;
}

function pkg(): { version: string } {
  return JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
}

function helpText(): string {
  return `Specstar — blind spec-driven development (milestone 1)

Usage:
  specstar init [--repo dir] [--no-sample] [--preset ollama|cloud-free]
  specstar doctor                  # Docker, Ollama reachable, model pulled
  specstar start [--port 4310] [--repo dir]
  specstar serve [--port 4310] [--repo dir] [--unsafe-local]
  specstar feature new <slug> [--title text] [--body-file path] [--supersedes 0001,0002] [--rewrite off|modify] [--no-start] [--unsafe-local]
  specstar status [run-id] [--json]
  specstar log [--json]
  specstar ui [--once]
  specstar dashboard [--once]
  specstar approve [run-id] [--unsafe-local]
  specstar spec-pr reject|merge <feature-id>
  specstar behaviours [--run] [--json]
  specstar spec diff <feature-id>
  specstar agent set <agent> --model <model> [--runner scripted|claude|codex|opencode]
  specstar agent prompt <agent> [--text text | --file path]
  specstar sandbox doctor [--json]
  specstar sandbox probe [--json] [--unsafe-local]
  specstar runner argv --runner claude|codex|opencode --model <model>
  specstar version
  specstar about

Feature branches live at refs/specstar/feat/<id>.
Spec PRs land on refs/specstar/suggest/<id>/<n> and target that feature branch.
The daemon listens on http://127.0.0.1:4310 and serves the studio UI.
specstar ui is the full-screen terminal dashboard. --once prints one frame and exits.
Non-interactive shells snapshot the dashboard instead of waiting for keys.
Package root: ${packageRoot()}
`;
}

void main();
