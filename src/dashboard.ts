import { AGENT_NAMES } from "./config.js";
import type { StudioSnapshot } from "./studio.js";
import { loadStudio } from "./studio.js";
import {
  badge,
  clip,
  colorEnabled,
  frame,
  pad,
  paint,
  riskTone,
  termSize,
  visibleLength,
  VIEWS,
  type ViewName,
} from "./term.js";

export async function renderStatus(repo: string, width = termSize().width): Promise<string> {
  const studio = await loadStudio(repo);
  return renderOverview(studio, width).join("\n");
}

export async function renderLog(repo: string, width = termSize().width): Promise<string> {
  const studio = await loadStudio(repo);
  return renderTimeline(studio, width).join("\n");
}

export async function renderOnce(repo: string, width = termSize().width): Promise<string> {
  const studio = await loadStudio(repo);
  const enabled = colorEnabled();
  const lines = [
    ...header(studio, width, enabled),
    "",
    paint("Pipeline", "1", enabled),
    ...pipelineDiagram(studio, width, enabled),
    "",
    paint("Features", "1", enabled),
    ...featureTable(studio, width, enabled),
    "",
    paint("Spec PRs", "1", enabled),
    ...specTable(studio, width, enabled),
    "",
    paint("Agents", "1", enabled),
    ...agentTable(studio, width, enabled),
    "",
    paint("Sandbox", "1", enabled),
    ...sandboxBlock(studio, width, enabled),
  ];
  return lines.join("\n");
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
  let studio = await loadStudio(repo);
  let closed = false;
  const draw = () => {
    const { width, height } = termSize();
    const lines = renderView(studio, VIEWS[view], selected, width, height);
    process.stdout.write(`\x1b[H\x1b[2J${lines.join("\n")}`);
  };
  const refresh = async () => {
    try {
      studio = await loadStudio(repo);
      if (!closed) draw();
    } catch (error) {
      if (!closed) process.stderr.write(`\n${error instanceof Error ? error.message : String(error)}\n`);
    }
  };
  draw();
  const timer = setInterval(() => void refresh(), 1500);
  await new Promise<void>((resolve) => {
    const onData = (buf: Buffer) => {
      const key = buf.toString("utf8");
      if (key === "q" || key === "\u0003") {
        cleanup();
        resolve();
        return;
      }
      if (key === "h" || key === "\u001b[D") view = (view + VIEWS.length - 1) % VIEWS.length;
      else if (key === "l" || key === "\u001b[C" || key === "\t") view = (view + 1) % VIEWS.length;
      else if (key >= "1" && key <= "5") view = Number(key) - 1;
      else if (key === "j" || key === "\u001b[B") selected += 1;
      else if (key === "k" || key === "\u001b[A") selected = Math.max(0, selected - 1);
      else if (key === "r") {
        void refresh();
        return;
      }
      const max = itemCount(studio, VIEWS[view]);
      if (selected >= max) selected = Math.max(0, max - 1);
      draw();
    };
    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearInterval(timer);
      stdin.off("data", onData);
      if (stdin.isTTY) stdin.setRawMode(false);
      process.stdout.write("\x1b[?25h\x1b[?1049l");
    };
    stdin.on("data", onData);
  });
}

function renderOverview(studio: StudioSnapshot, width: number): string[] {
  const enabled = colorEnabled();
  return [
    ...header(studio, width, enabled),
    "",
    ...pipelineDiagram(studio, width, enabled),
    "",
    ...featureTable(studio, width, enabled).slice(0, 12),
    "",
    ...specTable(studio, width, enabled).slice(0, 6),
    "",
    ...agentTable(studio, width, enabled),
    "",
    ...sandboxBlock(studio, width, enabled).slice(0, 8),
  ];
}

function renderTimeline(studio: StudioSnapshot, width: number): string[] {
  const enabled = colorEnabled();
  const lines = [...header(studio, width, enabled), "", paint("Feature provenance", "1", enabled), ""];
  if (studio.features.length === 0) {
    lines.push("No features on this branch yet.");
    return lines;
  }
  for (const feature of studio.features) {
    const mark = feature.landed ? paint("●", "32", enabled) : paint("○", "2", enabled);
    lines.push(`${mark} ${paint(feature.id, "1", enabled)}  ${clip(feature.title, Math.max(10, width - 20))}`);
    lines.push(`  ${badge(feature.status, feature.status === "landed" ? "pass" : feature.status === "failed" ? "fail" : "info", enabled)}  supersedes ${feature.supersedes.join(", ") || "—"}`);
    if (feature.landed) {
      const t = feature.landed.trailers;
      lines.push(`  ${feature.landed.short}  ${clip(feature.landed.subject, Math.max(10, width - 16))}`);
      lines.push(`  Feature-Revision ${t.featureRevision ?? "—"}   Verifier ${t.verifierResult ?? "—"}`);
      lines.push(`  Prompts-Commit ${short(t.promptsCommit)}   Run ${t.specstarRun ?? "—"}`);
      lines.push(`  Implementor ${t.implementorModel ?? "—"}   Tester ${t.testerModel ?? "—"}`);
    } else {
      lines.push("  No land commit with Verifier-Result on this branch yet.");
    }
    lines.push("");
  }
  return lines;
}

function renderView(studio: StudioSnapshot, view: ViewName, selected: number, width: number, height: number): string[] {
  const enabled = colorEnabled();
  const narrow = width < 78;
  const body = viewBody(studio, view, selected, width, enabled);
  const detail = detailPane(studio, view, selected, enabled);
  const hint = narrow
    ? "q quit  h/l view  j/k select  r refresh"
    : "q quit   h/l or 1–5 switch view   j/k select   r refresh   live every 1.5s";
  const chrome = [
    ...header(studio, width, enabled),
    navLine(view, width, enabled),
    "",
  ];
  const room = Math.max(6, height - chrome.length - 3);
  const shown = body.slice(0, narrow ? room : Math.max(4, room - detail.length - 1));
  const lines = [...chrome, ...shown];
  if (!narrow) {
    lines.push("");
    lines.push(...detail);
  }
  while (lines.length < height - 1) lines.push("");
  lines.push(paint(clip(hint, width), "2", enabled));
  return lines.slice(0, height);
}

function viewBody(studio: StudioSnapshot, view: ViewName, selected: number, width: number, enabled: boolean): string[] {
  if (view === "Pipeline") return markSelected(pipelineDiagram(studio, width, enabled), selected);
  if (view === "Features") return markSelected(featureTable(studio, width, enabled), selected);
  if (view === "Spec PRs") return markSelected(specTable(studio, width, enabled), selected);
  if (view === "Agents") return markSelected(agentTable(studio, width, enabled), selected);
  return sandboxBlock(studio, width, enabled);
}

function detailPane(studio: StudioSnapshot, view: ViewName, selected: number, enabled: boolean): string[] {
  if (view === "Features") {
    const feature = studio.features[selected];
    if (!feature) return [paint("No feature selected.", "2", enabled)];
    return [
      paint(`${feature.id}  ${feature.title}`, "1", enabled),
      `${feature.path}  rev ${feature.revision}  ${feature.ref}`,
      feature.landed
        ? `landed ${feature.landed.short}  prompts ${short(feature.landed.trailers.promptsCommit)}  ${feature.landed.trailers.verifierResult ?? ""}`
        : "Not landed through a Specstar merge commit yet.",
    ];
  }
  if (view === "Spec PRs") {
    const pr = studio.specPrs[selected];
    if (!pr) return [paint("No spec PR selected.", "2", enabled)];
    return [
      paint(`${pr.head}  →  ${pr.target}`, "1", enabled),
      `${pr.summary || "Verifier opened this suggestion after the suite failed."}`,
      `auto-merge ≤ ${studio.config.autoMergeMaxRisk}  rounds ${studio.config.maxAutoRounds}`,
    ];
  }
  if (view === "Agents") {
    const name = AGENT_NAMES[selected];
    if (!name) return [];
    const agent = studio.config.agents[name];
    const history = studio.promptHistory[name][0];
    return [
      paint(name, "1", enabled),
      `${agent.runner}  ${agent.model}`,
      history ? `latest prompt ${history.short}  features ${history.features.join(", ") || "—"}` : "No prompt commit yet.",
    ];
  }
  if (view === "Pipeline") {
    const run = studio.runs[selected] ?? studio.runs[0];
    if (!run) return [paint("No runs recorded in .specstar/runs.", "2", enabled)];
    return [
      paint(run.id, "1", enabled),
      `${run.featureId} ${run.slug}  ${run.status}  ${run.stage}  round ${run.round}`,
      run.anchorMismatch
        ? run.anchorMismatch.match
          ? "anchors match"
          : `mismatch  impl [${run.anchorMismatch.onlyImplementor.join(", ")}]  test [${run.anchorMismatch.onlyTester.join(", ")}]`
        : "plans not recorded",
    ];
  }
  return [
    paint("Isolation", "1", enabled),
    `mode ${studio.sandbox.requested} → ${studio.sandbox.effective}`,
    studio.sandbox.fallbackReason ?? "Docker sandbox available.",
  ];
}

function header(studio: StudioSnapshot, width: number, enabled: boolean): string[] {
  const title = paint("Specstar", "1;33", enabled);
  const meta = [
    studio.branch,
    studio.headShort ?? "no-head",
    badge(studio.sandbox.effective === "docker" ? "docker" : `sandbox ${studio.sandbox.effective}`, studio.sandbox.effective === "docker" ? "info" : "warn", enabled),
    `prompts ${studio.promptsShort ?? "—"}`,
  ].join("  ");
  const line = `${title}  ${meta}`;
  return frame("studio", [clip(line, Math.max(10, width - 4))], width, enabled);
}

function navLine(active: ViewName, width: number, enabled: boolean): string {
  const parts = VIEWS.map((view) => (view === active ? paint(` ${view} `, "1;30;43", enabled) : paint(` ${view} `, "2", enabled)));
  return clip(parts.join(paint(" ", "0", enabled)), width);
}

function pipelineDiagram(studio: StudioSnapshot, width: number, enabled: boolean): string[] {
  const run = studio.runs[0];
  const stage = run?.stage ?? "";
  const mark = (name: string, on: boolean) => badge(name, on ? "warn" : "muted", enabled);
  const sanityOn = ["need_sanity", "need_plan", "need_approval"].includes(stage) || stage === "need_sanity";
  const planOn = stage === "need_plan" || stage === "need_approval";
  const execOn = stage === "need_execute";
  const verifyOn = stage === "need_verify" || stage === "need_spec_merge";
  const landed = run?.status === "landed" || stage === "done";
  const spec = stage === "need_spec_merge" || (run?.specPrs?.length ?? 0) > 0;
  const lines = [
    `${mark("Sanity", sanityOn || Boolean(run))} ──▶  parallel blind plans  ──▶  ${mark("Verifier", verifyOn)}  ──▶  ${landed ? badge("Landed on main", "pass", enabled) : spec ? badge("Spec PR loopback", "warn", enabled) : badge("Landed on main", "muted", enabled)}`,
    "",
    `          ${mark("Implementor", planOn || execOn)}   app tree     sandbox isolated`,
    `          ${mark("Tester", planOn || execOn)}        tests/       sandbox isolated`,
  ];
  if (width < 78) {
    return [
      mark("1 Sanity", Boolean(run)),
      mark("2 Implementor", planOn || execOn) + "  app tree",
      mark("2 Tester", planOn || execOn) + "  tests/",
      mark("3 Verifier", verifyOn),
      landed ? badge("4 Landed on main", "pass", enabled) : badge("4 Spec PR or idle", spec ? "warn" : "muted", enabled),
    ];
  }
  if (run) {
    lines.push("");
    lines.push(`${run.id}  ${run.featureId} ${run.slug}  ${badge(run.status, run.status === "landed" ? "pass" : run.status === "failed" ? "fail" : "info", enabled)}  ${run.stage}`);
  } else {
    lines.push("");
    lines.push(paint("No active run file. Features already on main are listed below.", "2", enabled));
  }
  return lines;
}

function featureTable(studio: StudioSnapshot, width: number, enabled: boolean): string[] {
  if (studio.features.length === 0) return ["No feature files in features/."];
  const lines = [paint("ID     STATUS       SUPERSEDES  LAND     TITLE", "2", enabled)];
  for (const feature of studio.features) {
    const status = badge(feature.status, feature.status === "landed" ? "pass" : feature.status === "failed" ? "fail" : "info", enabled);
    const toneWidth = feature.status.length + 2;
    const padded = status + " ".repeat(Math.max(0, 12 - toneWidth));
    const supersedes = (feature.supersedes.join(",") || "—").padEnd(10);
    const sha = (feature.landed?.short ?? "—").padEnd(8);
    if (width < 78) lines.push(`${paint(feature.id, "1", enabled)} ${status} ${clip(feature.title, 22)}`);
    else lines.push(`${paint(feature.id, "1", enabled)}  ${padded}  ${paint(supersedes, "2", enabled)} ${paint(sha, "2", enabled)} ${clip(feature.title, Math.max(12, width - 48))}`);
  }
  return lines;
}

function specTable(studio: StudioSnapshot, width: number, enabled: boolean): string[] {
  const policy = `auto-merge ≤ ${studio.config.autoMergeMaxRisk}   max rounds ${studio.config.maxAutoRounds}`;
  if (studio.specPrs.length === 0) return [policy, paint("No spec PRs on refs/specstar/suggest or in run state.", "2", enabled)];
  const lines = [policy];
  for (const pr of studio.specPrs) {
    lines.push(
      `${badge(pr.risk, riskTone(pr.risk), enabled)} ${badge(pr.state, pr.state === "merged" ? "pass" : "warn", enabled)}  ${clip(`${pr.head} → ${pr.target}`, Math.max(16, width - 28))}`,
    );
  }
  return lines;
}

function agentTable(studio: StudioSnapshot, width: number, enabled: boolean): string[] {
  const lines: string[] = [];
  for (const name of AGENT_NAMES) {
    const agent = studio.config.agents[name];
    const latest = studio.promptHistory[name][0];
    const linked = latest?.features.length ? latest.features.join(",") : "—";
    if (width < 78) {
      lines.push(`${paint(name, "1", enabled)}  ${agent.runner}`);
      lines.push(`  ${clip(agent.model, width - 4)}  prompt ${latest?.short ?? "—"}`);
    } else {
      lines.push(
        `${paint(pad(name, 13), "1", enabled)} ${pad(agent.runner, 10)} ${clip(agent.model, 28)}  ${latest?.short ?? "—"}  features ${linked}`,
      );
    }
  }
  return lines;
}

function sandboxBlock(studio: StudioSnapshot, width: number, enabled: boolean): string[] {
  const command = studio.sandbox.commands.scripted.join(" ");
  const lines = [
    `requested ${studio.sandbox.requested}   effective ${badge(studio.sandbox.effective, studio.sandbox.effective === "docker" ? "info" : "warn", enabled)}   docker ${studio.sandbox.dockerAvailable ? "up" : "down"}`,
    studio.sandbox.fallbackReason ?? "Container sandbox can run the agent entrypoint.",
    "",
    paint("Blind clone", "1", enabled),
    ...studio.sandbox.blindness.map((line) => `  ${line}`),
    "",
    paint("Directory ownership", "1", enabled),
    ...studio.sandbox.boundaries.map((item) => `  ${pad(item.path, 14)} ${pad(item.owner, 16)} ${item.rule}`),
    "",
    paint("docker run", "1", enabled),
    "mount  one bind only: <clone>:/work",
    clip(command, Math.max(20, width - 2)),
  ];
  return lines;
}

function markSelected(lines: string[], selected: number): string[] {
  if (lines.length === 0) return lines;
  const index = Math.min(selected, lines.length - 1);
  return lines.map((line, i) => (i === index ? `▸ ${line}` : `  ${line}`));
}

function itemCount(studio: StudioSnapshot, view: ViewName): number {
  if (view === "Features") return Math.max(1, studio.features.length);
  if (view === "Spec PRs") return Math.max(1, studio.specPrs.length);
  if (view === "Agents") return AGENT_NAMES.length;
  if (view === "Pipeline") return Math.max(1, studio.runs.length);
  return 1;
}

function short(sha: string | undefined): string {
  return sha ? sha.slice(0, 7) : "—";
}

void visibleLength;
