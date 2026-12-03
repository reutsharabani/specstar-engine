import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { AgentName, Risk, RunnerKind } from "./config.js";
import { checkFeatureContract } from "./frontmatter.js";
import { featureAnchors } from "./feature.js";
import type { Sandbox } from "./sandbox.js";
import { SpecstarError } from "./util.js";

export type PhaseName = "sanity" | "plan" | "execute" | "verify";

export interface AgentRequest {
  agent: AgentName;
  phase: PhaseName;
  model: string;
  runner: RunnerKind;
  prompt: string;
  featureId: string;
  featureMarkdown: string;
  round: number;
  testOutput?: string;
  /** Sanity only: may the agent rewrite the spec into Specstar structure? */
  rewrite?: "modify" | "off";
}

export interface AgentResult {
  ok: boolean;
  summary: string;
  anchors: string[];
  risk?: Risk;
  specSuggestion?: string;
  /** Sanity only, in modify mode: the whole feature file rewritten into Specstar structure. */
  rewrittenSpec?: string;
  rawLog: string;
  sandboxPort?: string;
  command?: string[];
}

export interface AgentRunner {
  readonly kind: RunnerKind;
  run(request: AgentRequest, sandbox: Sandbox): Promise<AgentResult>;
}

interface ScriptedAction {
  ok?: boolean;
  summary?: string;
  anchors?: string[];
  files?: Array<{ path: string; contents: string; mode?: string }>;
  risk?: Risk;
  specSuggestion?: string;
  rewrittenSpec?: string;
  commitMessage?: string;
}

export function createRunner(kind: RunnerKind): AgentRunner {
  if (kind === "scripted") return new ScriptedRunner();
  return new CodingCliRunner(kind);
}

// OpenCode v1 reads `permission`; v2 reads `permissions` rules. Deny web tools and questions in both.
export const OPENCODE_HEADLESS_CONFIG = JSON.stringify({
  permission: { websearch: "deny", webfetch: "deny", question: "deny" },
  permissions: ["websearch", "webfetch", "question"].map((action) => ({ action, resource: "*", effect: "deny" })),
});

export function buildCliInvocation(
  kind: Exclude<RunnerKind, "scripted">,
  model: string,
  prompt: string,
): { command: string; args: string[]; env?: Record<string, string> } {
  if (kind === "claude") {
    return {
      command: "claude",
      args: [
        "--print",
        "--output-format",
        "stream-json",
        "--verbose",
        "--permission-mode",
        "bypassPermissions",
        "--model",
        model,
        "--",
        prompt,
      ],
    };
  }
  if (kind === "codex") {
    return {
      command: "codex",
      args: [
        "exec",
        "--json",
        "--sandbox",
        "workspace-write",
        "--skip-git-repo-check",
        "--model",
        model,
        prompt,
      ],
    };
  }
  return {
    command: "opencode",
    args: ["run", "--format", "json", "--auto", "--model", model, "--standalone", prompt],
    // Web tools cannot pass the egress allowlist, and a headless run aborts on their prompt.
    env: { OPENCODE_CONFIG_CONTENT: OPENCODE_HEADLESS_CONFIG },
  };
}

export function composePrompt(request: AgentRequest, sandboxPort: number): string {
  return [
    `Agent: ${request.agent}`,
    `Phase: ${request.phase}`,
    `Model: ${request.model}`,
    `Feature: ${request.featureId}`,
    `Round: ${request.round}`,
    ...(request.agent === "sanity" ? [`Spec-Rewrite: ${request.rewrite ?? "off"}`] : []),
    `Sandbox-Port: ${sandboxPort}`,
    "",
    request.prompt.trim(),
    "",
    "## Feature document",
    "",
    "The feature file is also on disk at `.specstar/task/feature.md`.",
    "",
    request.featureMarkdown.trim(),
    "",
    request.testOutput
      ? `## Blackbox output\n\n\`\`\`\n${request.testOutput.trim()}\n\`\`\``
      : "",
    "",
    "## Required result",
    "",
    "Finish by printing a ```specstar-result JSON fence. Planning and execution anchors must be a JSON array of strings.",
  ]
    .filter((part) => part !== "")
    .join("\n");
}

class ScriptedRunner implements AgentRunner {
  readonly kind = "scripted" as const;

  async run(request: AgentRequest, sandbox: Sandbox): Promise<AgentResult> {
    const action = await resolveScriptedAction(request, sandbox.cloneDir);
    const applied = await sandbox.applyScripted({
      ...action,
      commit: request.phase === "execute",
      commitMessage:
        action.commitMessage ?? `specstar: ${request.agent} ${request.phase} for ${request.featureId}`,
    });
    if (applied.code !== 0) {
      throw new SpecstarError(
        `scripted ${request.agent} ${request.phase} failed in the ${sandbox.mode} sandbox: ${applied.stderr || applied.stdout}`,
        "agent_failed",
      );
    }
    const parsed = parseResultJson(applied.stdout);
    return {
      ok: parsed.ok !== false && action.ok !== false,
      summary: String(parsed.summary ?? action.summary ?? ""),
      anchors: asStrings(parsed.anchors ?? action.anchors),
      risk: normalizeRisk(parsed.risk ?? action.risk),
      specSuggestion:
        typeof parsed.specSuggestion === "string"
          ? parsed.specSuggestion
          : action.specSuggestion,
      rewrittenSpec: typeof parsed.rewrittenSpec === "string" ? parsed.rewrittenSpec : action.rewrittenSpec,
      rawLog: applied.stdout,
      sandboxPort: typeof parsed.sandboxPort === "string" ? parsed.sandboxPort : undefined,
      command: sandbox.lastCommand,
    };
  }
}

class CodingCliRunner implements AgentRunner {
  readonly kind: Exclude<RunnerKind, "scripted">;

  constructor(kind: Exclude<RunnerKind, "scripted">) {
    this.kind = kind;
  }

  async run(request: AgentRequest, sandbox: Sandbox): Promise<AgentResult> {
    const invocation = buildCliInvocation(
      this.kind,
      request.model,
      "Follow .specstar/task/prompt.md exactly. Print a specstar-result JSON fence when you finish.",
    );
    let result = await sandbox.exec(invocation.command, invocation.args, invocation.env);
    let rawLog = `${result.stdout}\n${result.stderr}`;
    let extracted = extractSpecstarResult(rawLog);
    const retries = Number(process.env.SPECSTAR_RATE_LIMIT_RETRIES ?? 6);
    const waitMs = Number(process.env.SPECSTAR_RATE_LIMIT_WAIT_MS ?? 60000);
    for (let attempt = 1; attempt <= retries && result.code !== 0 && !extracted && isRateLimited(rawLog); attempt++) {
      process.stderr.write(
        `specstar: ${this.kind} ${request.model} is rate limited; retry ${attempt}/${retries} in ${Math.round(waitMs / 1000)}s\n`,
      );
      await new Promise((resolve) => setTimeout(resolve, waitMs));
      result = await sandbox.exec(invocation.command, invocation.args, invocation.env);
      rawLog = `${result.stdout}\n${result.stderr}`;
      extracted = extractSpecstarResult(rawLog);
    }
    if (result.code !== 0 && !extracted) {
      const tail = (result.stderr || result.stdout).slice(-2000);
      throw new SpecstarError(
        `${this.kind} exited ${result.code}: ${tail}`,
        "agent_failed",
      );
    }
    if (!extracted) {
      throw new SpecstarError(
        `${this.kind} did not print a specstar-result block`,
        "agent_result_missing",
        { rawLog: rawLog.slice(0, 4000) },
      );
    }
    return {
      ok: extracted.ok !== false,
      summary: String(extracted.summary ?? ""),
      anchors: asStrings(extracted.anchors),
      risk: normalizeRisk(extracted.risk),
      specSuggestion:
        typeof extracted.specSuggestion === "string" ? extracted.specSuggestion : undefined,
      rewrittenSpec: typeof extracted.rewrittenSpec === "string" ? extracted.rewrittenSpec : undefined,
      rawLog,
      command: [invocation.command, ...invocation.args],
    };
  }
}

/** Free-tier and provider rate limits (HTTP 429). Specstar waits and reruns the agent. */
export function isRateLimited(log: string): boolean {
  return /provider\.free-limit|FreeUsageLimitError|"status":\s*429|rate.?limit/i.test(log);
}

async function resolveScriptedAction(request: AgentRequest, cloneDir: string): Promise<ScriptedAction> {
  const fromDir = await actionFromDirectory(request);
  if (fromDir) return fromDir;
  const fromFence = actionFromFence(request);
  if (fromFence) return fromFence;
  if (request.phase === "execute") return scaffoldAction(request, cloneDir);
  return builtinAction(request);
}

async function actionFromDirectory(request: AgentRequest): Promise<ScriptedAction | null> {
  const root = process.env.SPECSTAR_SCRIPTED_DIR;
  if (!root) return null;
  const candidates = [
    join(root, request.featureId, `r${request.round}`, `${request.phase}-${request.agent}.json`),
    join(root, request.featureId, `r${request.round}`, `${request.phase}.json`),
    join(root, request.featureId, `${request.phase}-${request.agent}.json`),
    join(root, request.featureId, `${request.phase}.json`),
  ];
  for (const candidate of candidates) {
    try {
      const raw = await readFile(candidate, "utf8");
      return JSON.parse(raw) as ScriptedAction;
    } catch {
      // try the next location
    }
  }
  return null;
}

function actionFromFence(request: AgentRequest): ScriptedAction | null {
  const match = request.featureMarkdown.match(/```specstar-scripted\s*([\s\S]*?)```/);
  if (!match) return null;
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(match[1]) as Record<string, unknown>;
  } catch {
    return null;
  }
  const roundKey = `r${request.round}`;
  const rounds = asRecord(parsed.rounds);
  const roundBlock = asRecord(rounds?.[String(request.round)] ?? rounds?.[roundKey]);
  const source = roundBlock ?? parsed;
  const phaseBlock = source[request.phase];
  if (!phaseBlock) return null;
  if (request.phase === "verify" || request.phase === "sanity") {
    return phaseBlock as ScriptedAction;
  }
  const byAgent = asRecord(phaseBlock);
  if (!byAgent) return phaseBlock as ScriptedAction;
  const action = byAgent[request.agent];
  return action ? (action as ScriptedAction) : null;
}

async function scaffoldAction(request: AgentRequest, cloneDir: string): Promise<ScriptedAction> {
  const id = request.featureId;
  if (request.agent === "implementor") {
    const title = request.featureMarkdown.match(/^title:\s*"?([^"\n]+)"?/m)?.[1] ?? id;
    return {
      ok: true,
      summary: `scaffold src/${id}-feature.txt from the feature`,
      anchors: featureAnchors(request.featureMarkdown),
      files: [{ path: `src/${id}-feature.txt`, contents: `${title}\n${id}\n` }],
    };
  }
  if (request.agent === "tester") {
    let manifest = { version: 1, runtime: "mixed", cases: [] as Array<{ id: string; feature: string; run: string; anchors?: string[] }> };
    try {
      manifest = JSON.parse(await readFile(join(cloneDir, "tests", "manifest.json"), "utf8"));
      if (!Array.isArray(manifest.cases)) manifest.cases = [];
    } catch {
      manifest = { version: 1, runtime: "mixed", cases: [] };
    }
    const caseId = `${id}-hello`;
    if (!manifest.cases.some((item) => item.id === caseId)) {
      manifest.cases.push({ id: caseId, feature: id, run: `sh tests/cases/${caseId}.sh`, anchors: featureAnchors(request.featureMarkdown) });
    }
    return {
      ok: true,
      summary: `blackbox check for ${id}`,
      anchors: featureAnchors(request.featureMarkdown),
      files: [
        {
          path: `tests/cases/${caseId}.sh`,
          contents: `#!/bin/sh\n# @feature: ${id}\nset -eu\ngrep -q '${id}' "src/${id}-feature.txt"\n`,
          mode: "755",
        },
        { path: "tests/manifest.json", contents: `${JSON.stringify(manifest, null, 2)}\n` },
      ],
    };
  }
  return builtinAction(request);
}

function builtinAction(request: AgentRequest): ScriptedAction {
  if (request.phase === "sanity") {
    const check = checkFeatureContract(request.featureMarkdown);
    return {
      ok: check.ok,
      summary: check.ok ? "success criteria and runtime contract are present" : check.reasons.join("; "),
      anchors: featureAnchors(request.featureMarkdown),
    };
  }
  if (request.phase === "plan") {
    const anchors = featureAnchors(request.featureMarkdown);
    return {
      ok: true,
      summary: `${request.agent} anchors taken from the feature document`,
      anchors,
    };
  }
  if (request.phase === "verify") {
    const failed = Boolean(request.testOutput && /FAIL /.test(request.testOutput));
    if (!failed) {
      return { ok: true, summary: "blackbox suite passed", anchors: [] };
    }
    return {
      ok: false,
      summary: "blackbox suite failed",
      risk: "high",
      anchors: [],
      specSuggestion: `${request.featureMarkdown.trim()}\n\n## Verifier notes\n\n${request.testOutput?.slice(0, 2000) ?? ""}\n`,
    };
  }
  throw new SpecstarError(
    `scripted runner has no ${request.phase} actions for ${request.agent} on feature ${request.featureId} round ${request.round}`,
    "scripted_missing",
  );
}

export function extractSpecstarResult(raw: string): ScriptedAction | null {
  const texts = [raw, ...jsonStreamTexts(raw)];
  for (const text of texts) {
    const matches = [...text.matchAll(/```specstar-result\s*([\s\S]*?)```/g)];
    if (matches.length === 0) continue;
    const body = matches[matches.length - 1][1];
    try {
      return JSON.parse(body) as ScriptedAction;
    } catch {
      continue;
    }
  }
  return null;
}

function jsonStreamTexts(raw: string): string[] {
  const texts: string[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) continue;
    try {
      const event = JSON.parse(trimmed) as Record<string, unknown>;
      collectStrings(event, texts);
    } catch {
      // not a json event
    }
  }
  return texts;
}

function collectStrings(value: unknown, into: string[], depth = 0): void {
  if (depth > 8 || value == null) return;
  if (typeof value === "string") {
    if (value.includes("specstar-result") || value.includes("\"anchors\"")) into.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, into, depth + 1);
    return;
  }
  if (typeof value === "object") {
    for (const item of Object.values(value as Record<string, unknown>)) {
      collectStrings(item, into, depth + 1);
    }
  }
}

function parseResultJson(stdout: string): ScriptedAction & { sandboxPort?: string } {
  const trimmed = stdout.trim();
  try {
    return JSON.parse(trimmed) as ScriptedAction & { sandboxPort?: string };
  } catch {
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start === -1 || end === -1) {
      throw new SpecstarError(`sandbox entry did not return JSON: ${trimmed.slice(0, 500)}`, "agent_failed");
    }
    return JSON.parse(trimmed.slice(start, end + 1)) as ScriptedAction & { sandboxPort?: string };
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function asStrings(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => String(item));
}

function normalizeRisk(value: unknown): Risk | undefined {
  if (value === "low" || value === "medium" || value === "high") return value;
  return undefined;
}
