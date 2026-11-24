import { AGENT_NAMES } from "./config.js";
import type { FeatureView, StudioSnapshot } from "./studio.js";
import { loadStudio } from "./studio.js";
import { clip, colorEnabled, paint, termSize, visibleLength } from "./term.js";

type Tab = (typeof TABS)[number];

const TABS = ["Pipeline", "Features", "Approvals", "Agents", "Sandbox"] as const;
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
  let closed = false;
  const draw = () => {
    const { width, height } = termSize();
    const lines = viewLines(studio, TABS[view], selected, width, height, tick);
    process.stdout.write(`\x1b[H\x1b[2J${lines.join("\n")}`);
  };
  draw();
  const timer = setInterval(() => {
    tick = (tick + 1) % 120;
    if (!closed) draw();
  }, 120);
  const refresh = setInterval(() => {
    loadStudio(repo).then((next) => {
      studio = next;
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
      else if (key >= "1" && key <= "5") view = Number(key) - 1;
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
    fit(`${spin(tick, on)} Implementor   app`, width),
    fit(`${spin(tick, on)} Tester        tests/`, width),
    "",
    "Features",
    ...[...studio.features].reverse().map((feature) => featureLine(feature, width, on, tick, false)),
    "",
    fit(`Sandbox  ${led(studio.sandbox.effective === "docker", on, tick)} ${studio.sandbox.effective}`, width),
  ];
}

function viewLines(studio: StudioSnapshot, view: Tab, selected: number, width: number, height: number, tick: number): string[] {
  const on = colorEnabled();
  const tabs = TABS.map((name, index) => (name === view ? paint(` ${index + 1} ${name} `, "1;30;43", on) : ` ${index + 1} ${name} `)).join("");
  const landed = studio.features.filter((feature) => feature.status === "landed").length;
  const head = [
    fit(tabs, width),
    fit(`${led(true, on, tick)} ${studio.branch} ${studio.headShort ?? "—"}  ${bar(landed, Math.max(1, studio.features.length), 10)}`, width),
    "",
  ];
  const body = tabBody(studio, view, selected, width, on, tick);
  const lines = [...head, ...body];
  while (lines.length < height - 1) lines.push("");
  lines.push(fit(paint("q quit   h l views   j k select", "2", on), width));
  return lines.slice(0, height).map((line) => fit(line, width));
}

function tabBody(studio: StudioSnapshot, view: Tab, selected: number, width: number, on: boolean, tick: number): string[] {
  if (view === "Pipeline") {
    return [
      "Pipeline",
      "",
      fit(pipe(studio, on, tick, width), width),
      "",
      fit(`${mark(selected === 0, on)} ${spin(tick, on)} Implementor  app`, width),
      fit(`${mark(selected === 1, on)} ${spin(tick, on)} Tester       tests/`, width),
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
    fit(`${led(true, on, tick)} --no-local`, width),
    fit(`${led(true, on, tick)} no origin`, width),
    fit(`${led(true, on, tick)} /work`, width),
  ];
}

function pipe(studio: StudioSnapshot, on: boolean, tick: number, width: number): string {
  const active = studio.runs[0]?.status === "running" || studio.runs[0]?.status === "waiting";
  const dot = (name: string) => `${active ? spin(tick, on) : led(true, on, tick)} ${name}`;
  if (width < 72) return `${dot("Sanity")} ${dot("Impl")} ${dot("Test")}`;
  return `${dot("Sanity")} ━ ${dot("Implementor")} ━ ${dot("Tester")} ━ ${dot("Verifier")} ━ ${led(true, on, tick)} main`;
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
  if (view === "Features") return Math.max(1, studio.features.length);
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
