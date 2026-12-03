const params = new URLSearchParams(location.search);
const state = { view: location.hash.replace("#", "") || "pipeline", data: null, beh: null, preview: null, open: new Set(), rewrite: "modify" };

const VIEWS = [
  ["pipeline", "Pipeline", "<circle cx='5' cy='12' r='2'/><circle cx='12' cy='12' r='2'/><circle cx='19' cy='12' r='2'/><path d='M7 12h3M14 12h3'/>"],
  ["features", "Features", "<path d='M5 6h14M5 12h14M5 18h14'/>"],
  ["behaviours", "Behaviours", "<path d='M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z'/><path d='M8.5 12l2.5 2.5 5-5'/>"],
  ["approvals", "Approvals", "<path d='M4 13l3-8h10l3 8v6H4z'/><path d='M4 13h5l1 2h4l1-2h5'/>"],
  ["agents", "Agents", "<rect x='6' y='6' width='12' height='12' rx='2'/><path d='M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4'/>"],
  ["sandbox", "Sandbox", "<path d='M12 3l8 4.5v9L12 21l-8-4.5v-9z'/><path d='M12 12l8-4.5M12 12L4 7.5M12 12v9'/>"],
];
const TITLES = Object.fromEntries(VIEWS.map(([key, title]) => [key, title]));
TITLES.compose = "New feature";

const ICON = {
  done: "<path d='M5 13l4 4L19 7'/>",
  fail: "<path d='M6 6l12 12M18 6L6 18'/>",
  wait: "<path d='M9 5v14M15 5v14'/>",
  todo: "<circle cx='12' cy='12' r='3'/>",
  active: "<path d='M12 3a9 9 0 1 0 9 9'/>",
  unrun: "<circle cx='12' cy='12' r='8'/><path d='M12 8v4l3 2'/>",
  untested: "<circle cx='12' cy='12' r='7' stroke-dasharray='3 3'/>",
  pass: "<path d='M5 13l4 4L19 7'/>",
  plus: "<path d='M12 5v14M5 12h14'/>",
  merge: "<circle cx='6' cy='6' r='2'/><circle cx='6' cy='18' r='2'/><circle cx='18' cy='12' r='2'/><path d='M6 8v8M8 6c6 0 8 2 8 6'/>",
  diff: "<path d='M8 4v16M16 4v16M5 8h6M13 16h6'/>",
  edit: "<path d='M4 20l4-1 11-11-3-3L5 16z'/>",
  info: "<circle cx='12' cy='12' r='9'/><path d='M12 11v5M12 8h.01'/>",
  play: "<path d='M7 5l12 7-12 7z'/>",
  low: "<path d='M5 13l4 4L19 7'/>",
  medium: "<path d='M12 4l9 16H3z'/><path d='M12 10v4M12 17h.01'/>",
  high: "<path d='M8 3h8l5 5v8l-5 5H8l-5-5V8z'/><path d='M12 8v5M12 16h.01'/>",
  file: "<path d='M7 3h8l4 4v14H7z'/>",
  sandbox: "<path d='M12 3l8 4.5v9L12 21l-8-4.5v-9z'/>",
  ban: "<circle cx='12' cy='12' r='9'/><path d='M6 6l12 12'/>",
};
const svg = (name, cls = "") => `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[name] || name}</svg>`;

const STEP_LABEL = { sanity: "Sanity", plan: "Plan", implement: "Build", test: "Test", verify: "Verify", land: "Land" };
const TONE = { done: "pass", pass: "pass", fail: "fail", active: "run", wait: "warn", todo: "idle", unrun: "warn", untested: "idle", landed: "pass", "on-main": "pass", waiting: "warn", "in-progress": "run", failed: "fail", merged: "pass", open: "warn", rejected: "fail", low: "pass", medium: "warn", high: "fail" };
const STATUS_ICON = { landed: "done", "on-main": "done", waiting: "wait", "in-progress": "active", failed: "fail", merged: "done", open: "wait", rejected: "fail" };

document.getElementById("nav").innerHTML = VIEWS.map(([key, title, icon], index) =>
  `<button data-view="${key}" aria-label="${title}" title="${title} (${index + 1})"><svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icon}</svg><span>${title}</span><i class="dot" hidden></i></button>`).join("");
document.getElementById("nav").addEventListener("click", (event) => {
  const button = event.target.closest("button");
  if (button) show(button.dataset.view);
});
window.addEventListener("hashchange", () => show(location.hash.replace("#", "") || "pipeline"));
for (const id of ["drawer", "modal"]) {
  document.getElementById(id).addEventListener("click", (event) => {
    if (event.target.id === id || event.target.closest("[data-close]")) closeLayers();
  });
}
document.addEventListener("keydown", (event) => {
  if (event.target.matches("input, textarea, select") || event.metaKey || event.ctrlKey) {
    if (event.key === "Escape") event.target.blur();
    return;
  }
  if (event.key === "Escape") closeLayers();
  else if (/^[1-6]$/.test(event.key)) show(VIEWS[Number(event.key) - 1][0]);
  else if (event.key.toLowerCase() === "n") show("compose");
  else if (event.key.toLowerCase() === "a") document.querySelector("[data-approve], [data-merge]")?.click();
});

boot();

async function boot() {
  if (!params.has("shot")) bindEvents();
  await refresh();
  await show(TITLES[state.view] ? state.view : "pipeline");
}

const TOASTS = {
  "run.landed": ["pass", "done", "Landed"],
  "run.failed": ["fail", "fail", "Rejected"],
  "run.waiting": ["warn", "wait", "Needs you"],
  "spec-pr.opened": ["fail", "fail", "Rejected · spec PR"],
  "spec-pr.merged": ["pass", "merge", "Spec merged"],
  "spec-pr.rejected": ["fail", "ban", "Spec dismissed"],
  "spec.rewritten": ["run", "edit", "Spec rewritten"],
};

function bindEvents() {
  const source = new EventSource("/api/events");
  const pulse = document.getElementById("pulse");
  source.onopen = () => { pulse.className = "led pass"; };
  source.onerror = () => { pulse.className = "led fail"; };
  const names = ["run.phase", "run.waiting", "run.landed", "run.failed", "run.approved", "spec-pr.opened", "spec-pr.merged", "spec-pr.rejected", "spec.rewritten", "prompt.updated"];
  for (const name of names) {
    source.addEventListener(name, (event) => {
      if (TOASTS[name]) {
        let id = "";
        try { id = JSON.parse(event.data).featureId || ""; } catch { /* no payload */ }
        toast(...TOASTS[name], id);
      }
      refresh().catch(() => {});
    });
  }
}

async function refresh() {
  const [overview, beh] = await Promise.all([load("/api/overview"), load("/api/behaviours").catch(() => null)]);
  if (overview.error) throw new Error(overview.error);
  state.data = overview;
  state.beh = beh && !beh.error ? beh : null;
  paintNav();
  paintTop();
  if (state.view !== "compose") render();
}

async function show(view) {
  state.view = TITLES[view] ? view : "pipeline";
  history.replaceState(null, "", `#${state.view}`);
  closeLayers();
  paintNav();
  paintTop();
  render();
}

function paintNav() {
  const data = state.data;
  for (const button of document.querySelectorAll(".nav button")) {
    const key = button.dataset.view;
    button.classList.toggle("active", key === state.view);
    if (key === state.view) button.setAttribute("aria-current", "page"); else button.removeAttribute("aria-current");
    const dot = button.querySelector(".dot");
    const attention = data && ((key === "approvals" && needsYou(data).length > 0) || (key === "behaviours" && state.beh?.totals.fail > 0));
    if (dot) { dot.hidden = !attention; dot.className = `dot ${key === "behaviours" ? "fail" : "warn"}`; }
  }
}

function paintTop() {
  const data = state.data;
  document.getElementById("topbar").innerHTML = `
    <h1>${TITLES[state.view]}</h1>
    <div class="chips">
      ${data ? `<span class="chip idle mono" title="Branch">${esc(data.branch)}</span>${data.headShort ? `<span class="chip idle mono" title="HEAD">${esc(data.headShort)}</span>` : ""}` : ""}
      ${data ? sandboxChip(data) : ""}
    </div>
    <button class="btn primary" data-new aria-label="New feature" title="New feature (N)">${svg("plus")}<span>New</span></button>`;
  document.querySelector("[data-new]").addEventListener("click", () => show("compose"));
}

function sandboxChip(data) {
  const docker = data.sandbox.effective === "docker";
  return `<span class="chip ${docker ? "pass" : "warn"}" title="${docker ? "Agents run in Docker" : "Agents run on this machine"}">${svg("sandbox")}${docker ? "Docker" : "Local"}</span>`;
}

function render() {
  const root = document.getElementById("view");
  const data = state.data;
  if (!data) { root.innerHTML = `<div class="empty"><span class="spin"></span></div>`; return; }
  const body = { pipeline: pipelineHtml, features: featuresHtml, behaviours: behavioursHtml, approvals: approvalsHtml, agents: agentsHtml, sandbox: sandboxHtml, compose: composeHtml }[state.view];
  root.innerHTML = body(data);
  bind(root);
}

/* ---------- shared bits ---------- */

function statusIcon(kind, title) {
  const tone = TONE[kind] || "idle";
  const icon = STATUS_ICON[kind] || kind;
  const label = title || kind;
  return `<span class="chip ${tone} icon-only" title="${esc(label)}" aria-label="${esc(label)}">${kind === "active" || kind === "in-progress" ? `<span class="spin sm"></span>` : svg(icon)}</span>`;
}

function riskChip(risk) {
  return `<span class="chip ${TONE[risk] || "idle"}" title="Risk: ${esc(risk)}" aria-label="Risk ${esc(risk)}">${svg(risk)}<b>${risk === "medium" ? "Med" : cap(risk)}</b></span>`;
}

function ring(value, size = 56, tone = "pass", label = "") {
  const r = 20;
  const c = 2 * Math.PI * r;
  const pct = Math.max(0, Math.min(1, value));
  return `<svg class="ring ${tone}" width="${size}" height="${size}" viewBox="0 0 48 48" role="img" aria-label="${esc(label || `${Math.round(pct * 100)}%`)}"><circle cx="24" cy="24" r="${r}" class="track"/><circle cx="24" cy="24" r="${r}" class="val" stroke-dasharray="${(c * pct).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 24 24)"/><text x="24" y="28" text-anchor="middle">${Math.round(pct * 100)}</text></svg>`;
}

function segbar(f) {
  const total = Math.max(1, f.anchors.length);
  const part = (n, cls) => (n ? `<i class="${cls}" style="flex:${n}"></i>` : "");
  return `<span class="segbar" role="img" aria-label="${f.pass} pass, ${f.fail} fail, ${f.unrun} not run, ${f.untested} untested of ${total}">${part(f.pass, "pass")}${part(f.fail, "fail")}${part(f.unrun, "warn")}${part(f.untested, "idle")}${f.anchors.length ? "" : `<i class="idle" style="flex:1"></i>`}</span>`;
}

function stepper(run) {
  const steps = run?.steps || ["sanity", "plan", "implement", "test", "verify", "land"].map((key) => ({ key, state: "todo" }));
  return `<ol class="stepper" aria-label="Pipeline">${steps.map((step, index) => `
    <li class="step ${step.state}" ${step.state === "fail" ? 'aria-label="Rejected"' : ""}>
      <span class="node">${step.state === "active" ? `<span class="spin"></span>` : svg(step.state === "done" ? "done" : step.state === "fail" ? "fail" : step.state === "wait" ? "wait" : "todo")}</span>
      <span class="lbl">${STEP_LABEL[step.key]}</span>
      ${step.state === "fail" ? `<span class="chip fail">Rejected</span>` : ""}
    </li>${index < steps.length - 1 ? `<li class="link ${steps[index + 1].state === "todo" ? "" : steps[index].state === "done" ? "done" : ""}" aria-hidden="true"></li>` : ""}`).join("")}</ol>`;
}

function rejectionCard(run, data) {
  const r = run.rejection;
  const pr = data.specPrs.find((item) => item.featureId === run.featureId && item.n === r.specPr);
  const open = run.stage === "need_spec_merge" && pr?.state === "open";
  const where = { sanity: "Sanity", implement: "Build", test: "Test", verify: "Verify" }[r.step];
  return `<section class="reject" aria-label="Rejected">
    <header>
      <span class="big-x">${svg("fail")}</span>
      <div><h2>Rejected <small>· ${where}${r.dismissed ? " · dismissed" : ""}</small></h2>
        <span class="mono muted">${esc(run.featureId)} ${esc(run.slug)}</span></div>
      ${r.risk ? riskChip(r.risk) : ""}
    </header>
    ${r.failed?.length ? `<ul class="fails">${r.failed.map((item) => `<li><span class="chip fail icon-only" title="Failed">${svg("fail")}</span><div><b class="mono">${esc(item.id)}</b><code>${esc(item.line)}</code></div>${item.anchors?.length ? `<span class="anchors">${item.anchors.slice(0, 2).map((a) => `<span class="chip idle mono">${esc(a)}</span>`).join("")}</span>` : ""}</li>`).join("")}</ul>` : ""}
    ${r.paths?.length ? `<div class="paths" title="${esc(r.agent || "agent")} touched forbidden paths">${svg("ban")}${r.paths.map((p) => `<span class="chip fail mono">${esc(p)}</span>`).join("")}</div>` : ""}
    ${!r.failed?.length && !r.paths?.length ? `<p class="line">${esc(r.summary)}</p>` : ""}
    ${r.summary && (r.failed?.length || r.paths?.length) ? `<details><summary>Why</summary><p class="line">${esc(r.summary)}</p></details>` : ""}
    ${open ? `<footer>
      <button class="btn primary" data-merge="${pr.featureId}/${pr.n}" title="Merge the spec change and re-run (A)">${svg("merge")}Merge spec change</button>
      <button class="btn" data-pr="${pr.featureId}/${pr.n}">${svg("diff")}Diff</button>
      <button class="btn danger" data-reject="${pr.featureId}/${pr.n}" title="Dismiss the spec PR; the feature will not land">${svg("ban")}Dismiss</button>
    </footer>` : ""}
  </section>`;
}

function needsYou(data) {
  return [...data.runs.filter((run) => run.stage === "need_approval"), ...data.specPrs.filter((pr) => pr.state === "open")];
}

/* ---------- views ---------- */

function pipelineHtml(data) {
  const run = data.runs[0];
  const total = data.features.length;
  const landed = data.features.filter((feature) => feature.status === "landed").length;
  if (!run && !total) return empty("No features yet", "New feature", "compose");
  const rejected = run?.rejection && (run.stage === "need_spec_merge" || run.stage === "failed");
  const rewritten = run?.rewrite?.rewritten;
  return `
    <section class="card hero">
      ${ring(total ? landed / total : 0, 64, "pass", `${landed} of ${total} landed`)}
      <div class="grow">
        <div class="mono title">${run ? `${esc(run.featureId)} ${esc(run.slug)}` : "—"}</div>
        <div class="chips">
          ${run ? `<span class="chip ${rejected ? "fail" : TONE[run.status] || "idle"}" title="${esc(run.stage)}">${rejected ? svg("fail") + "Rejected" : esc(runLabel(run))}</span>` : ""}
          ${rewritten ? `<button class="chip run link-chip" data-rewrite="${esc(run.featureId)}" title="Spec was rewritten. Compare with the original.">${svg("edit")}Rewritten</button>` : ""}
          ${run?.rewrite && !run.rewrite.rewritten ? `<span class="chip idle" title="Spec used as written">${svg("file")}Raw</span>` : ""}
          <span class="chip idle" title="Features landed">${landed}/${total}</span>
        </div>
      </div>
    </section>
    <section class="card">${stepper(run)}</section>
    ${rejected ? rejectionCard(run, data) : ""}
    ${run?.stage === "need_approval" ? `<section class="card ask"><span class="chip warn icon-only">${svg("wait")}</span><div class="grow"><b>Plans ready</b>${run.anchorMismatch && !run.anchorMismatch.match ? ` <span class="chip warn" title="Implementor and tester named different anchors">${svg("medium")}Anchors differ</span>` : ` <span class="chip pass icon-only" title="Anchors match">${svg("done")}</span>`}</div><button class="btn primary" data-approve="${esc(run.id)}">Approve <kbd>A</kbd></button></section>` : ""}
    <h3 class="sect">Recent</h3>
    ${featureRows([...data.features].reverse().slice(0, 5))}`;
}

function runLabel(run) {
  if (run.status === "landed") return "Landed";
  if (run.status === "failed") return "Failed";
  if (run.status === "waiting") return "Waiting";
  return "Running";
}

function featureRows(features) {
  if (!features.length) return empty("No features yet", "New feature", "compose");
  const beh = new Map((state.beh?.features || []).map((item) => [item.id, item]));
  return `<ul class="rows">${features.map((feature) => {
    const b = beh.get(feature.id);
    const covered = b && b.anchors.length ? b.anchors.length - b.untested : 0;
    return `<li><button class="row" data-feature="${feature.id}">
      ${statusIcon(feature.status)}
      <b class="mono">${esc(feature.id)}</b>
      <span class="grow ellipsis">${esc(feature.title)}</span>
      ${feature.supersedes.length ? `<span class="chip idle mono" title="Replaces ${esc(feature.supersedes.join(", "))}">→${esc(feature.supersedes.join(","))}</span>` : ""}
      ${b ? `<span class="mini" title="${covered}/${b.anchors.length} behaviours have a test">${segbar(b)}</span>` : ""}
      ${feature.landed ? sha(feature.landed.sha, feature.landed.short) : ""}
    </button></li>`;
  }).join("")}</ul>`;
}

function featuresHtml(data) {
  return featureRows([...data.features].reverse());
}

function behavioursHtml() {
  const beh = state.beh;
  if (!beh || !beh.features.length) return empty("No behaviours yet", "New feature", "compose");
  const t = beh.totals;
  const source = beh.sources.at(-1);
  return `
    <section class="card hero">
      ${ring(t.coverage, 64, t.fail ? "fail" : "pass", `${Math.round(t.coverage * 100)}% of behaviours have a test`)}
      <div class="grow">
        <div class="chips">
          <span class="chip pass" title="Pass">${svg("done")}${t.pass}</span>
          <span class="chip ${t.fail ? "fail" : "idle"}" title="Fail">${svg("fail")}${t.fail}</span>
          <span class="chip ${t.unrun ? "warn" : "idle"}" title="Mapped, not run yet">${svg("unrun")}${t.unrun}</span>
          <span class="chip idle" title="No test maps to these">${svg("untested")}${t.untested}</span>
        </div>
        <div class="muted small" title="Pass and fail come from the last verifier run or suite run. Coverage counts anchors that at least one case lists.">${source ? `last: ${esc(source.label)} · ${ago(source.at)}` : "not run yet"}</div>
      </div>
      <button class="btn" data-suite title="Run every case now">${svg("play")}Run suite</button>
    </section>
    <div class="acc">${[...beh.features].reverse().map(behaviourFeature).join("")}</div>`;
}

function behaviourFeature(f) {
  const open = state.open.has(f.id) || f.fail > 0;
  const covered = f.anchors.length - f.untested;
  const kind = f.fail ? "fail" : f.anchors.length && f.pass === f.anchors.length ? "pass" : f.untested === f.anchors.length ? "untested" : "unrun";
  return `<details class="feat" data-acc="${f.id}" ${open ? "open" : ""}>
    <summary>
      ${statusIcon(kind, kind === "pass" ? "All pass" : kind === "fail" ? "Failing" : kind === "untested" ? "Untested" : "Partly run")}
      <b class="mono">${esc(f.id)}</b>
      <span class="grow ellipsis">${esc(f.title)}</span>
      ${f.supersededBy.length ? `<span class="chip idle mono" title="Superseded by ${esc(f.supersededBy.join(", "))}">←${esc(f.supersededBy.join(","))}</span>` : ""}
      ${segbar(f)}
      <span class="count mono" title="Behaviours with a test">${covered}/${f.anchors.length}</span>
    </summary>
    ${f.anchors.length ? `<ul class="anchors-list">${f.anchors.map((row) => `<li class="${row.status}">
      ${statusIcon(row.status, { pass: "Pass", fail: "Fail", unrun: "Mapped, not run", untested: "No test" }[row.status])}
      <code class="grow ellipsis" title="${esc(row.anchor)}">${esc(row.anchor)}</code>
      ${row.supersededBy.length ? `<span class="chip idle mono" title="Same anchor restated by ${esc(row.supersededBy.join(", "))}">→${esc(row.supersededBy.join(","))}</span>` : ""}
      ${row.cases.length ? row.cases.slice(0, 2).map((c) => `<span class="chip ${c.ok === false ? "fail" : c.ok ? "pass" : "idle"} mono" title="${c.via === "name" ? "Matched by name in the case id, not declared by the tester" : "Declared by the tester in tests/manifest.json"}${c.line ? ` — ${esc(c.line)}` : ""}">${esc(c.id)}${c.via === "name" ? " ~" : ""}</span>`).join("") : `<span class="muted small">no case</span>`}
      ${row.cases.find((c) => c.line) ? `<code class="line">${esc(row.cases.find((c) => c.line).line)}</code>` : ""}
    </li>`).join("")}</ul>` : `<p class="muted pad">No anchors</p>`}
  </details>`;
}

function approvalsHtml(data) {
  const waiting = data.runs.filter((run) => run.stage === "need_approval");
  const open = data.specPrs.filter((pr) => pr.state === "open");
  const rejected = data.runs.filter((run) => run.rejection && (run.stage === "need_spec_merge" || run.stage === "failed"));
  if (!waiting.length && !open.length && !rejected.length) return empty("All clear", "New feature", "compose", "done");
  return `<div class="stack">
    ${waiting.map((run) => `<section class="card ask"><span class="chip warn icon-only" title="Plan gate">${svg("wait")}</span><b class="mono">${esc(run.featureId)}</b><span class="grow ellipsis">${esc(run.title)}</span><button class="btn primary" data-approve="${esc(run.id)}">Approve <kbd>A</kbd></button></section>`).join("")}
    ${rejected.slice(0, 3).map((run) => rejectionCard(run, data)).join("")}
    ${open.filter((pr) => !rejected.some((run) => run.featureId === pr.featureId && run.stage === "need_spec_merge")).map((pr) => `<section class="card ask">${riskChip(pr.risk)}<b class="mono">${esc(pr.featureId)}·${pr.n}</b><span class="grow"></span>
      <button class="btn" data-pr="${pr.featureId}/${pr.n}">${svg("diff")}Diff</button>
      <button class="btn danger" data-reject="${pr.featureId}/${pr.n}">${svg("ban")}Dismiss</button>
      <button class="btn primary" data-merge="${pr.featureId}/${pr.n}">${svg("merge")}Merge</button></section>`).join("")}
  </div>`;
}

function agentsHtml(data) {
  return `<div class="grid">${["sanity", "implementor", "tester", "verifier"].map((name) => {
    const agent = data.config.agents[name];
    const latest = (data.promptHistory[name] || [])[0];
    return `<section class="card agent">
      <div class="top"><h3>${name}</h3>${name === "sanity" ? `<span class="chip ${data.config.specRewrite === "modify" ? "run" : "idle"}" title="Spec rewrite: ${data.config.specRewrite}">${svg("edit")}${data.config.specRewrite}</span>` : ""}</div>
      <div class="chips"><span class="chip idle">${esc(agent.runner)}</span><span class="chip idle mono ellipsis" title="${esc(agent.model)}">${esc(agent.model)}</span></div>
      <div class="row-end">${latest ? sha(latest.sha, latest.short) : "<span></span>"}<button class="btn" data-prompt="${name}">${svg("edit")}Prompt</button></div>
    </section>`;
  }).join("")}</div>`;
}

function sandboxHtml(data) {
  const docker = data.sandbox.effective === "docker";
  const cmd = data.sandbox.commands.scripted.join(" ");
  return `<section class="card sand">
    <div class="hero">${statusIcon(docker ? "done" : "wait", docker ? "Docker" : "Local")}<h2>${docker ? "Docker" : "Local"}</h2></div>
    <div class="split" role="img" aria-label="Implementor owns the app, tester owns tests"><span class="app">app</span><span class="tests">tests/</span></div>
    <div class="chips">
      <span class="chip pass">${svg("done")}no .git</span>
      <span class="chip pass">${svg("done")}network ${esc(data.config.network || "none")}</span>
      <span class="chip pass">${svg("done")}/work</span>
    </div>
    <button class="btn" id="docker-cmd" type="button">${svg("file")}docker run</button>
    <span class="hidden-cmd" hidden>${esc(cmd)}</span>
  </section>`;
}

function empty(text, action, view, icon = "plus") {
  return `<div class="empty"><span class="chip ${icon === "done" ? "pass" : "idle"} icon-only big">${svg(icon)}</span><h2>${esc(text)}</h2><button class="btn primary" data-go="${view}">${svg("plus")}${esc(action)}</button></div>`;
}

/* ---------- composer ---------- */

const EXAMPLES = {
  counter: { title: "Count by one", criteria: "Calling increment(0) returns 1.\nCalling increment(41) returns 42.\nRunning the program with argument 41 prints 42 and exits 0.", contract: "Command `node src/counter.mjs 41` prints `42` and exits 0.", anchors: "fn:increment, cmd:node src/counter.mjs, out:42", supersedes: "" },
  trapman: { title: "Trap the other player", criteria: "Two players move around a maze from one keyboard.\nA snare arms a trap on the floor cell that player is facing.\nThe other player freezes for three of their turns after stepping on that trap.", contract: "Command `node src/arena.mjs --demo` exits 0 and its stdout contains `caught=p2`.", anchors: "cmd:node src/arena.mjs --demo, out:caught=p2", supersedes: "" },
};
const CHECKS = [["Title", "Name"], ["Outcomes", "True"], ["Contract", "Check"], ["Anchors", "Names"]];

function composeHtml(data) {
  state.rewrite = state.rewrite || data.config.specRewrite || "modify";
  return `<form class="form" id="composer">
    <div class="example-row">
      <button class="btn" type="button" data-example="counter">Fill the counter example</button>
      <button class="btn" type="button" data-example="trapman">Fill the maze example</button>
      <a class="btn" href="/help" title="Short guide">${svg("info")}How to write a feature</a>
    </div>
    <div class="ready"><span id="ring">${ring(0, 44, "run", "Ready 0 of 4")}</span>
      <div class="checks" id="checks">${CHECKS.map(([key, label]) => `<span class="chip idle" data-check="${key}">${svg("todo")}${label}</span>`).join("")}</div>
    </div>
    <label><span class="field-name">Name <i class="tip" title="Becomes the file name. A few words.">${svg("info")}</i></span><input name="title" placeholder="Count by one" /></label>
    <label><span class="field-name">What must be true <i class="tip" title="One checkable outcome per line.">${svg("info")}</i></span><textarea name="criteria" placeholder="Calling increment(41) returns 42."></textarea></label>
    <label><span class="field-name">How to check <i class="tip" title="The exact command and output, in backticks. The tester may call only this.">${svg("info")}</i></span><textarea name="contract" placeholder="Command \`node src/counter.mjs 41\` prints 42 and exits 0."></textarea></label>
    <label><span class="field-name">Anchors <i class="tip" title="Short ids both agents repeat. Each becomes a row in Behaviours.">${svg("info")}</i></span><input name="anchors" placeholder="cmd:node src/counter.mjs, out:42" /></label>
    <label><span class="field-name">Replaces <i class="tip" title="Only if this changes an older feature. Example: 0001.">${svg("info")}</i></span><input name="supersedes" placeholder="optional · 0001" /></label>
    <div class="toggle-row">
      <span class="field-name">Rewrite spec <i class="tip" title="Modify: sanity restates your text in Specstar's shape; yours is kept as reference. Off: used as written.">${svg("info")}</i></span>
      <div class="seg" role="radiogroup" aria-label="Rewrite spec">
        <button type="button" role="radio" data-rewrite-mode="modify" aria-checked="${state.rewrite === "modify"}" class="${state.rewrite === "modify" ? "on" : ""}">${svg("edit")}Modify</button>
        <button type="button" role="radio" data-rewrite-mode="off" aria-checked="${state.rewrite === "off"}" class="${state.rewrite === "off" ? "on" : ""}">${svg("file")}Off</button>
      </div>
    </div>
    <details class="preview-block"><summary>Spec preview</summary><pre class="spec-preview" id="spec-preview">—</pre><p class="reasons" id="spec-reasons"></p></details>
    <div class="actions"><button class="btn primary" id="start-feature" type="submit" disabled>${svg("play")}Start</button></div>
  </form>`;
}

function paintReadiness(form) {
  const body = formBody(form);
  const flags = {
    Title: body.title.trim().length > 1,
    Outcomes: body.criteria.join(" ").trim().length > 20,
    Contract: /`[^`]+`|\b(exit|returns|prints|GET|command)\b/i.test(body.contract.join(" ")),
    Anchors: body.anchors.length > 0,
  };
  const score = Object.values(flags).filter(Boolean).length;
  form.querySelector("#ring").innerHTML = ring(score / 4, 44, score === 4 ? "pass" : "run", `Ready ${score} of 4`);
  form.querySelectorAll("[data-check]").forEach((node) => {
    const on = flags[node.dataset.check];
    node.className = `chip ${on ? "pass" : "idle"}`;
    node.firstElementChild.outerHTML = svg(on ? "done" : "todo");
  });
  const start = form.querySelector("#start-feature");
  if (start) start.disabled = score < 4;
  clearTimeout(paintReadiness.timer);
  const ticket = (paintReadiness.ticket = (paintReadiness.ticket || 0) + 1);
  paintReadiness.timer = setTimeout(async () => {
    const response = await fetch("/api/features/preview", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if (ticket !== paintReadiness.ticket) return;
    state.preview = await response.json();
    const preview = form.querySelector("#spec-preview");
    const reasons = form.querySelector("#spec-reasons");
    if (preview) preview.textContent = state.preview.markdown || "—";
    if (reasons) reasons.textContent = state.preview.ok ? "" : (state.preview.reasons || []).join(" · ");
    if (start) start.disabled = !state.preview.ok;
  }, 200);
}

function formBody(form) {
  const data = new FormData(form);
  const lines = (name) => String(data.get(name) || "").split("\n").map((line) => line.trim()).filter(Boolean);
  const list = (name) => String(data.get(name) || "").split(",").map((item) => item.trim()).filter(Boolean);
  return { slug: slugify(String(data.get("title") || "feature")), title: String(data.get("title") || ""), criteria: lines("criteria"), contract: lines("contract"), anchors: list("anchors"), supersedes: list("supersedes") };
}

function fillExample(form, name) {
  const example = EXAMPLES[name];
  if (!example) return;
  for (const key of ["title", "criteria", "contract", "anchors", "supersedes"]) form.elements[key].value = example[key];
}

/* ---------- wiring ---------- */

function bind(root) {
  root.querySelectorAll("[data-sha]").forEach((node) => node.addEventListener("click", (event) => { event.stopPropagation(); copy(node.dataset.sha); toast("idle", "done", "Copied"); }));
  root.querySelectorAll("[data-feature]").forEach((node) => node.addEventListener("click", () => openFeature(node.dataset.feature)));
  root.querySelectorAll("[data-go]").forEach((node) => node.addEventListener("click", () => show(node.dataset.go)));
  root.querySelectorAll("[data-approve]").forEach((node) => node.addEventListener("click", () => act(node, () => fetch(`/api/runs/${node.dataset.approve}/approve`, { method: "POST" }))));
  root.querySelectorAll("[data-merge]").forEach((node) => node.addEventListener("click", () => act(node, () => fetch(`/api/spec-prs/${node.dataset.merge}/merge`, { method: "POST" }))));
  root.querySelectorAll("[data-reject]").forEach((node) => node.addEventListener("click", () => act(node, () => fetch(`/api/spec-prs/${node.dataset.reject}/reject`, { method: "POST" }))));
  root.querySelectorAll("[data-pr]").forEach((node) => node.addEventListener("click", () => openDiff(`/api/spec-prs/${node.dataset.pr}/diff`)));
  root.querySelectorAll("[data-prompt]").forEach((node) => node.addEventListener("click", () => openPrompt(node.dataset.prompt)));
  root.querySelectorAll("[data-rewrite]").forEach((node) => node.addEventListener("click", () => openFeature(node.dataset.rewrite, "spec↔raw")));
  root.querySelectorAll("[data-acc]").forEach((node) => node.addEventListener("toggle", () => { if (node.open) state.open.add(node.dataset.acc); else state.open.delete(node.dataset.acc); }));
  root.querySelector("[data-suite]")?.addEventListener("click", (event) => act(event.currentTarget, () => fetch("/api/behaviours/run", { method: "POST" })));
  root.querySelector("#docker-cmd")?.addEventListener("click", () => openSheet("docker run", `<pre class="diff">${esc(state.data.sandbox.commands.scripted.join(" "))}</pre>`));
  const form = root.querySelector("#composer");
  if (!form) return;
  const paint = () => paintReadiness(form);
  form.addEventListener("input", paint);
  form.querySelectorAll("[data-example]").forEach((node) => node.addEventListener("click", () => { fillExample(form, node.dataset.example); paint(); }));
  form.querySelectorAll("[data-rewrite-mode]").forEach((node) => node.addEventListener("click", () => {
    state.rewrite = node.dataset.rewriteMode;
    form.querySelectorAll("[data-rewrite-mode]").forEach((other) => {
      const on = other === node;
      other.classList.toggle("on", on);
      other.setAttribute("aria-checked", String(on));
    });
  }));
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!state.preview?.ok) return;
    const button = form.querySelector("#start-feature");
    button.disabled = true;
    try {
      const response = await fetch("/api/features", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...formBody(form), body: state.preview.markdown, rewrite: state.rewrite, start: true }) });
      if (!response.ok) {
        toast("fail", "fail", (await response.json()).error || "Could not start");
        button.disabled = false;
        return;
      }
      await refresh();
      show("pipeline");
    } catch (error) {
      toast("fail", "fail", error.message || "Could not start");
      button.disabled = false;
    }
  });
  const pending = params.get("example");
  if (pending && EXAMPLES[pending]) fillExample(form, pending);
  paint();
}

async function openFeature(id, tab = "spec") {
  const feature = state.data.features.find((item) => item.id === id);
  if (!feature) return;
  const [diff, rewrite] = await Promise.all([
    feature.landed ? load(`/api/features/${id}/diff`).then((b) => b.diff) : "",
    load(`/api/features/${id}/rewrite`).catch(() => null),
  ]);
  const behaviour = state.beh?.features.find((item) => item.id === id);
  drawFeature(feature, { diff, rewrite, behaviour }, tab);
}

function drawFeature(feature, extra, tab) {
  const t = feature.landed?.trailers || {};
  const tabs = ["spec", "behaviours", ...(extra.rewrite?.rewritten ? ["spec↔raw"] : []), "trailers", "diff"];
  const body = {
    spec: () => `<div class="md">${markdown(feature.markdown)}</div>`,
    behaviours: () => extra.behaviour ? behaviourFeature({ ...extra.behaviour }).replace("<details", "<details open") : "",
    "spec↔raw": () => `<div class="two"><div><h4>Raw</h4><pre class="diff">${esc(extra.rewrite.raw)}</pre></div><div><h4>Spec</h4><pre class="diff">${esc(extra.rewrite.current)}</pre></div></div><h4>Diff</h4><pre class="diff">${diffHtml(extra.rewrite.diff || "—")}</pre>`,
    trailers: () => `<div class="kv">${kv("Feature", t.feature)}${kv("Revision", t.featureRevision)}${kv("Rewrite", t.specRewrite)}${kv("Prompts", t.promptsCommit)}${kv("Run", t.specstarRun)}${kv("Implementor", t.implementorModel)}${kv("Tester", t.testerModel)}${kv("Verifier", t.verifierResult)}</div>`,
    diff: () => `<pre class="diff">${diffHtml(extra.diff || "—")}</pre>`,
  }[tab] || (() => "");
  openSheet(`${feature.id}  ${feature.title}`, `<div class="tabs" role="tablist">${tabs.map((name) => `<button role="tab" aria-selected="${name === tab}" class="${name === tab ? "on" : ""}" data-tab="${name}">${esc(name)}</button>`).join("")}</div>${body()}`);
  document.querySelectorAll("[data-tab]").forEach((node) => node.addEventListener("click", () => drawFeature(feature, extra, node.dataset.tab)));
}

async function openDiff(url) {
  const body = await load(url);
  openSheet("Diff", `<pre class="diff">${diffHtml(body.diff || "—")}</pre>`);
}

async function openPrompt(name) {
  const body = await load(`/api/agents/${name}/prompt`);
  const modal = document.getElementById("modal");
  modal.hidden = false;
  modal.innerHTML = `<form class="dialog" role="dialog" aria-label="${esc(name)} prompt"><h2>${esc(name)}</h2><textarea name="content" aria-label="Prompt">${esc(body.content || "")}</textarea>
    <div class="actions"><button class="btn primary" type="submit">Commit</button><button class="btn" type="button" data-close>Close</button></div></form>`;
  const form = modal.querySelector("form");
  form.querySelector("textarea").focus();
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    await act(form.querySelector(".btn"), () => fetch(`/api/agents/${name}/prompt`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ content: new FormData(form).get("content") }) }));
    closeLayers();
  });
}

function openSheet(title, body) {
  const drawer = document.getElementById("drawer");
  drawer.hidden = false;
  drawer.innerHTML = `<div class="sheet" role="dialog" aria-label="${esc(title)}"><div class="sheet-head"><h2>${esc(title)}</h2><button class="btn" data-close aria-label="Close">${svg("fail")}<kbd>Esc</kbd></button></div>${body}</div>`;
  drawer.querySelector("[data-close]").focus();
}
function closeLayers() {
  document.getElementById("drawer").hidden = true;
  document.getElementById("modal").hidden = true;
}

function toast(tone, icon, text, id = "") {
  const box = document.getElementById("toasts");
  const node = document.createElement("div");
  node.className = `toast ${tone}`;
  node.innerHTML = `${svg(icon)}<b>${esc(text)}</b>${id ? `<span class="mono">${esc(id)}</span>` : ""}`;
  box.append(node);
  setTimeout(() => node.classList.add("out"), 3600);
  setTimeout(() => node.remove(), 4000);
}

async function act(button, request) {
  if (button) button.disabled = true;
  try {
    const response = await request();
    if (!response.ok) toast("fail", "fail", (await response.json()).error || "Failed");
    await refresh();
  } finally {
    if (button) button.disabled = false;
  }
}

/* ---------- helpers ---------- */

async function load(url) {
  const response = await fetch(url);
  return response.json();
}
function sha(full, short) {
  const chip = String(short || full || "").replace(/\s+/g, "").slice(0, 7);
  return `<span class="sha" role="button" tabindex="0" data-sha="${esc(String(full || "").trim())}" title="Copy ${esc(String(full || "").trim())}">${esc(chip)}</span>`;
}
function kv(name, value) { return `<span>${name}</span><b>${esc(value || "—")}</b>`; }
function copy(value) { navigator.clipboard?.writeText(value).catch(() => {}); }
function cap(text) { return text.charAt(0).toUpperCase() + text.slice(1); }
function ago(iso) {
  const seconds = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (seconds < 90) return "now";
  if (seconds < 5400) return `${Math.round(seconds / 60)}m`;
  if (seconds < 129600) return `${Math.round(seconds / 3600)}h`;
  return `${Math.round(seconds / 86400)}d`;
}
function slugify(title) { return title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "feature"; }
function markdown(source) {
  return String(source).replace(/^---[\s\S]*?\n---\n?/, "").split("\n").map((line) => {
    if (line.startsWith("## ")) return `<h2>${inline(line.slice(3))}</h2>`;
    if (line.startsWith("# ")) return `<h1>${inline(line.slice(2))}</h1>`;
    if (line.startsWith("- ")) return `<p>• ${inline(line.slice(2))}</p>`;
    return line.trim() ? `<p>${inline(line)}</p>` : "";
  }).join("");
}
function inline(text) { return esc(text).replace(/`([^`]+)`/g, "<code>$1</code>"); }
function diffHtml(text) {
  return String(text).split("\n").map((line) => {
    const kind = line.startsWith("+") && !line.startsWith("+++") ? "add" : line.startsWith("-") && !line.startsWith("---") ? "del" : line.startsWith("@@") ? "hunk" : "";
    return `<div class="${kind}">${esc(line) || " "}</div>`;
  }).join("");
}
function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
}
