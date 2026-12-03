import { AGENT_NAMES } from "./config.js";
import type { FeatureView, StudioSnapshot } from "./studio.js";
import { loadStudio } from "./studio.js";
import { loadBehaviours, type BehavioursReport, type FeatureBehaviours, type AnchorStatus } from "./behaviours.js";
import { pipelineSteps, type Step } from "./steps.js";
import { clip, colorEnabled, paint, termSize, visibleLength } from "./term.js";

type Tab = (typeof TABS)[number];

const TABS = ["Pipeline", "Features", "Behaviours", "Approvals", "Agents", "Sandbox"] as const;
const SPIN = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

export async function renderStatus(repo: string, width = termSize().width): Promise<string> {
  return statusLines(await loadStudio(repo), width, 0).join("\n");
}

export async function renderLog(repo: string, width = termSize().width): Promise<string> {
  return logLines(await loadStudio(repo), width).join("\n");
}

export async function renderOnce(repo: string, width = termSize().width): Promise<string> {
  return onceLines(await loadStudio(repo), width, 0).join("\n");
}

export async function runInteractive(repo: string): Promise<void> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    process.stdout.write(`${await renderOnce(repo)}\n`);
    return;
  }
  const stdin = process.stdin;
  stdin.setRawMode(true);
  stdin.resume();
  process.stdout.write("\x1b[?1049h\x1b[?25l");
  let view = 0;
  let selected = 0;
  let tick = 0;
  let studio = await loadStudio(repo);
  let report = await loadBehaviours(repo, studio).catch(() => null);
  let closed = false;
  const draw = () => {
    const { width, height } = termSize();
    const lines = viewLines(studio, TABS[view], selected, width, height, tick, report);
    process.stdout.write(`\x1b[H\x1b[2J${lines.join("\n")}`);
  };
  draw();
  const timer = setInterval(() => {
    tick = (tick + 1) % 120;
    if (!closed) draw();
  }, 120);
  const refresh = setInterval(() => {
    loadStudio(repo).then(async (next) => {
      studio = next;
      report = await loadBehaviours(repo, next).catch(() => report);
    }).catch(() => undefined);
  }, 1500);
  await new Promise<void>((resolve) => {
    const onData = (buf: Buffer) => {
      const key = buf.toString("utf8");
      if (key === "q" || key === "\u0003") {
        cleanup();
        resolve();
        return;
      }
      if (key === "h" || key === "\u001b[D") view = (view + TABS.length - 1) % TABS.length;
      else if (key === "l" || key === "\u001b[C" || key === "\t") view = (view + 1) % TABS.length;
      else if (key >= "1" && key <= "6") view = Number(key) - 1;
      else if (key === "j" || key === "\u001b[B") selected += 1;
      else if (key === "k" || key === "\u001b[A") selected = Math.max(0, selected - 1);
      const max = count(studio, TABS[view]);
      if (selected >= max) selected = Math.max(0, max - 1);
      draw();
    };
    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearInterval(timer);
      clearInterval(refresh);
      stdin.off("data", onData);
      if (stdin.isTTY) stdin.setRawMode(false);
      process.stdout.write("\x1b[?25h\x1b[?1049l");
    };
    stdin.on("data", onData);
  });
}

function statusLines(studio: StudioSnapshot, width: number, tick: number): string[] {
  const on = colorEnabled();
  const landed = studio.features.filter((feature) => feature.status === "landed").length;
  const total = Math.max(1, studio.features.length);
  return [
    fit(`${led(true, on, tick)} Specstar  ${studio.branch}  ${studio.headShort ?? "—"}  prompts ${studio.promptsShort ?? "—"}`, width),
    fit(`${bar(landed, total, 12)}  ${landed}/${studio.features.length}`, width),
    "",
    fit(pipe(studio, on, tick, width), width),
    fit(studio.features.map((feature) => feature.id).join(" "), width),
    fit(AGENT_NAMES.map((name) => `${led(true, on, tick)} ${name}`).join("  "), width),
    fit(`${led(studio.sandbox.effective === "docker", on, tick)} sandbox ${studio.sandbox.effective}`, width),
  ];
}

function logLines(studio: StudioSnapshot, width: number): string[] {
  const on = colorEnabled();
  return [...studio.features].reverse().map((feature) => featureLine(feature, width, on, 0, true));
}

function onceLines(studio: StudioSnapshot, width: number, tick: number): string[] {
  const on = colorEnabled();
  const landed = studio.features.filter((feature) => feature.status === "landed").length;
  const total = Math.max(1, studio.features.length);
  return [
    fit(`${led(true, on, tick)} Specstar  ${studio.branch}  ${studio.headShort ?? "—"}`, width),
    fit(`${bar(landed, total, Math.min(20, Math.max(8, width - 16)))}  ${landed}/${studio.features.length}`, width),
    "",
    "Pipeline",
    fit(pipe(studio, on, tick, width), width),
    ...rejectionLines(studio, width, on),
    ...agentRows(studio, on, tick, width),
    "",
    "Features",
    ...[...studio.features].reverse().map((feature) => featureLine(feature, width, on, tick, false)),
    "",
    fit(`Sandbox  ${led(studio.sandbox.effective === "docker", on, tick)} ${studio.sandbox.effective}`, width),
  ];
}

function viewLines(studio: StudioSnapshot, view: Tab, selected: number, width: number, height: number, tick: number, report: BehavioursReport | null = null): string[] {
  const on = colorEnabled();
  const tabs = TABS.map((name, index) => (name === view ? paint(` ${index + 1} ${name} `, "1;30;43", on) : ` ${index + 1} ${name} `)).join("");
  const landed = studio.features.filter((feature) => feature.status === "landed").length;
  const head = [
    fit(tabs, width),
    fit(`${led(true, on, tick)} ${studio.branch} ${studio.headShort ?? "—"}  ${bar(landed, Math.max(1, studio.features.length), 10)}`, width),
    "",
  ];
  const body = tabBody(studio, view, selected, width, on, tick, report);
  const lines = [...head, ...body];
  while (lines.length < height - 1) lines.push("");
  lines.push(fit(paint("q quit · h/l view · j/k pick · 1-6 jump", "2", on), width));
  return lines.slice(0, height).map((line) => fit(line, width));
}

function tabBody(studio: StudioSnapshot, view: Tab, selected: number, width: number, on: boolean, tick: number, report: BehavioursReport | null = null): string[] {
  if (view === "Behaviours") return report ? behaviourLines(report, selected, width, on) : ["…"];
  if (view === "Pipeline") {
    return [
      "Pipeline",
      "",
      fit(pipe(studio, on, tick, width), width),
      ...rejectionLines(studio, width, on),
      "",
      ...agentRows(studio, on, tick, width),
      "",
      fit(`${led(true, on, tick)} Verifier`, width),
      fit(`${led(true, on, tick)} main`, width),
    ];
  }
  if (view === "Features") {
    return [...studio.features].reverse().map((feature, index) => mark(index === selected, on) + featureLine(feature, width - 2, on, tick, false));
  }
  if (view === "Approvals") {
    if (studio.specPrs.length === 0 && !studio.runs.some((run) => run.status === "waiting")) {
      return [fit(`${led(true, on, tick)} All clear`, width)];
    }
    return [
      ...studio.runs.filter((run) => run.status === "waiting").map((run) => fit(`${led(false, on, tick)} ${run.featureId}  ${run.stage}`, width)),
      ...studio.specPrs.map((pr) => fit(`${led(pr.state !== "merged", on, tick)} ${pr.risk.toUpperCase()}  ${pr.featureId}/${pr.n}  ${pr.state}`, width)),
    ];
  }
  if (view === "Agents") {
    return AGENT_NAMES.map((name, index) => {
      const agent = studio.config.agents[name];
      const sha = studio.promptHistory[name][0]?.short ?? "—";
      return fit(`${mark(index === selected, on)} ${led(true, on, tick)} ${name.padEnd(12)} ${agent.runner.padEnd(10)} ${sha}`, width);
    });
  }
  return [
    fit(`${led(studio.sandbox.effective === "docker", on, tick)} ${studio.sandbox.effective}`, width),
    "",
    fit("app  ████████░░░░  tests", width),
    fit(`${led(true, on, tick)} no .git`, width),
    fit(`${led(true, on, tick)} network none`, width),
    fit(`${led(true, on, tick)} /work`, width),
  ];
}

const STEP_LABEL: Record<string, string> = { sanity: "Sanity", plan: "Plan", implement: "Impl", test: "Test", verify: "Verify", land: "Land" };

function agentRows(studio: StudioSnapshot, on: boolean, tick: number, width: number): string[] {
  const steps = pipelineSteps(studio.runs[0]);
  const of = (key: string) => stepCell(steps.find((step) => step.key === key) as Step, on, tick, false);
  return [fit(`${of("implement")} Implementor   app`, width), fit(`${of("test")} Tester        tests/`, width)];
}

function stepCell(step: Step, on: boolean, tick: number, label: boolean): string {
  const name = label ? ` ${STEP_LABEL[step.key]}` : "";
  if (step.state === "done") return paint("✓", "32", on) + name;
  if (step.state === "fail") return paint("✗", "1;31", on) + paint(name, "31", on);
  if (step.state === "wait") return led(true, on, tick) + name;
  if (step.state === "active") return spin(tick, on) + name;
  return paint("○", "2", on) + paint(name, "2", on);
}

function pipe(studio: StudioSnapshot, on: boolean, tick: number, width: number): string {
  const steps = pipelineSteps(studio.runs[0]);
  const joiner = paint(" ─ ", "2", on);
  const full = steps.map((step) => stepCell(step, on, tick, true)).join(joiner);
  if (visibleLength(full) <= width) return full;
  return steps.map((step) => stepCell(step, on, tick, false)).join(" ");
}

/** Red rejection block: failed cases, risk, forbidden paths. Mirrors the web Rejected state. */
function rejectionLines(studio: StudioSnapshot, width: number, on: boolean): string[] {
  const run = studio.runs[0];
  const r = run?.rejection;
  if (!r || (run.stage !== "need_spec_merge" && run.stage !== "failed")) return [];
  const head = `✗ Rejected · ${r.step}${r.risk ? ` · risk ${r.risk}` : ""}${r.dismissed ? " · dismissed" : ""}`;
  const lines = ["", fit(paint(head, "1;31", on), width)];
  for (const item of (r.failed ?? []).slice(0, 4)) lines.push(fit(`  ${paint("✗", "31", on)} ${item.id}  ${paint(item.line, "2", on)}`, width));
  if (r.paths?.length) lines.push(fit(`  ${paint("✗", "31", on)} ${r.paths.slice(0, 4).join("  ")}`, width));
  if (!r.failed?.length && !r.paths?.length) lines.push(fit(`  ${paint("✗", "31", on)} ${flat(r.summary)}`, width));
  if (run.stage === "need_spec_merge") lines.push(fit(paint("  specstar spec-pr merge|reject " + run.featureId, "2", on), width));
  return lines;
}

const STATUS_GLYPH: Record<AnchorStatus, [string, string]> = {
  pass: ["✓", "32"],
  fail: ["✗", "31"],
  unrun: ["◌", "33"],
  untested: ["○", "2"],
};

function behaviourLines(report: BehavioursReport, selected: number, width: number, on: boolean): string[] {
  const t = report.totals;
  const lines = [
    fit(`Behaviours  ${bar(t.anchors - t.untested, Math.max(1, t.anchors), 10)} ${Math.round(t.coverage * 100)}%  ${paint(`✓${t.pass}`, "32", on)} ${paint(`✗${t.fail}`, "31", on)} ${paint(`○${t.untested}`, "2", on)}`, width),
    "",
  ];
  const features = [...report.features].reverse();
  features.forEach((feature, index) => {
    lines.push(behaviourFeatureLine(feature, index === selected, width, on));
    if (index === selected) {
      for (const row of feature.anchors) {
        const [glyph, code] = STATUS_GLYPH[row.status];
        const via = row.cases[0] ? paint(`${row.cases[0].id}${row.cases[0].via === "name" ? " (by name)" : ""}`, "2", on) : paint("no case", "2", on);
        lines.push(fit(`    ${paint(glyph, code, on)} ${row.anchor}  ${via}`, width));
      }
    }
  });
  return lines;
}

function behaviourFeatureLine(feature: FeatureBehaviours, picked: boolean, width: number, on: boolean): string {
  const total = feature.anchors.length;
  const covered = total - feature.untested;
  const icon = feature.fail ? paint("✗", "31", on) : feature.untested === total && total ? paint("○", "2", on) : feature.pass === total && total ? paint("✓", "32", on) : paint("◌", "33", on);
  const prefix = `${mark(picked, on)}${icon} ${feature.id} ${bar(covered, Math.max(1, total), 6)} ${covered}/${total}  `;
  return fit(`${prefix}${clip(flat(feature.title), Math.max(0, width - visibleLength(prefix)))}`, width);
}

export async function renderBehaviours(repo: string, report?: BehavioursReport, featureId?: string, width = termSize().width): Promise<string> {
  const data = report ?? (await loadBehaviours(repo));
  const index = featureId ? [...data.features].reverse().findIndex((feature) => feature.id === featureId) : -1;
  return behaviourLines(data, index, width, colorEnabled()).join("\n");
}

function featureLine(feature: FeatureView, width: number, on: boolean, tick: number, verbose: boolean): string {
  const passed = feature.status === "landed";
  const dot = passed ? led(true, on, tick) : feature.status === "failed" ? paint("●", "31", on) : paint("○", "2", on);
  const sha = (feature.landed?.short ?? "—").slice(0, 7);
  const bits = passed ? "▰▰▰▰" : feature.status === "waiting" ? "▰▰▰░" : "▰░░░";
  const badge = passed ? "pass" : feature.status === "on-main" ? "main" : feature.status;
  const prefix = verbose
    ? `${dot} ${feature.id}  ${sha}  ${badge}  `
    : `${dot} ${feature.id} ${bits} ${sha}  `;
  const room = Math.max(0, width - visibleLength(prefix));
  return fit(`${prefix}${clip(flat(feature.title), room)}`, width);
}

function bar(done: number, total: number, cells: number): string {
  const filled = Math.round((done / Math.max(1, total)) * cells);
  return "█".repeat(filled) + "░".repeat(Math.max(0, cells - filled));
}

function led(live: boolean, on: boolean, tick: number): string {
  const glyph = live && tick % 8 < 4 ? "◉" : "●";
  return paint(glyph, live ? "32" : "33", on);
}

function spin(tick: number, on: boolean): string {
  return paint(SPIN[tick % SPIN.length], "33", on);
}

function mark(onRow: boolean, enabled: boolean): string {
  return onRow ? paint("▸ ", "33", enabled) : "  ";
}

function count(studio: StudioSnapshot, view: Tab): number {
  if (view === "Features" || view === "Behaviours") return Math.max(1, studio.features.length);
  if (view === "Agents") return AGENT_NAMES.length;
  if (view === "Approvals") return Math.max(1, studio.specPrs.length + studio.runs.filter((run) => run.status === "waiting").length);
  return 2;
}

function flat(text: string): string {
  return text.replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim();
}

function fit(text: string, width: number): string {
  const plain = text.replace(/\x1b\[[0-9;]*m/g, "");
  if (plain.length <= width) return text;
  if (width <= 1) return plain.slice(0, Math.max(0, width));
  return `${plain.slice(0, width - 1)}…`;
}
