const state = {
  view: location.hash.replace("#", "") || "pipeline",
  overview: null,
  selected: 0,
  events: [],
  preview: null,
  diff: "",
  prompts: {},
  busy: false,
};

const views = ["pipeline", "features", "compose", "approvals", "agents", "sandbox"];
const titles = {
  pipeline: ["Pipeline", "Sanity, two blind lanes, then the verifier."],
  features: ["Feature stream", "Ordered specs and the commits that landed them."],
  compose: ["Composer", "Write the contract. Sanity checks it before a run starts."],
  approvals: ["Approvals", "Plans waiting on you, and risk-graded spec PRs."],
  agents: ["Agent studio", "Models, runners, and prompts that commit themselves."],
  sandbox: ["Sandbox", "How isolation is actually enforced."],
};

document.getElementById("nav").addEventListener("click", (event) => {
  const button = event.target.closest("button");
  if (!button) return;
  show(button.dataset.view);
});
window.addEventListener("hashchange", () => show(location.hash.replace("#", "") || "pipeline"));

boot();

async function boot() {
  bindEvents();
  await refresh();
  await show(views.includes(state.view) ? state.view : "pipeline");
}

function bindEvents() {
  if (new URLSearchParams(location.search).has("shot")) return;
  const source = new EventSource("/api/events");
  const pulse = document.getElementById("pulse");
  source.onopen = () => pulse.classList.remove("off");
  source.onerror = () => pulse.classList.add("off");
  const names = ["ready", "run.started", "run.phase", "run.waiting", "run.approved", "run.landed", "run.failed", "spec-pr.opened", "spec-pr.merged", "anchor.report", "sandbox.selected", "prompt.updated"];
  for (const name of names) {
    source.addEventListener(name, (event) => {
      pushEvent(name, event.data);
      if (name !== "ready") refresh().catch((error) => note(String(error)));
    });
  }
}

async function show(view) {
  state.view = views.includes(view) ? view : "pipeline";
  history.replaceState(null, "", `#${state.view}`);
  for (const button of document.querySelectorAll(".nav button")) {
    button.classList.toggle("active", button.dataset.view === state.view);
  }
  const [heading, sub] = titles[state.view];
  document.getElementById("topbar").innerHTML = `<div><h1>${heading}</h1><p>${sub}</p></div><div class="pills" id="pills"></div>`;
  renderPills();
  if (state.view === "features") await ensureFeatureDiff();
  render();
}

async function refresh() {
  const response = await fetch("/api/overview");
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || "overview failed");
  state.overview = body;
  if (!state.picked && body.features?.length) {
    state.selected = body.features.length - 1;
    state.picked = true;
  }
  renderPills();
  renderRail();
  if (state.view === "features") await ensureFeatureDiff();
  if (state.view !== "compose") render();
}

async function ensureFeatureDiff() {
  const feature = state.overview?.features?.[state.selected];
  if (!feature?.landed || state.diffFor === feature.id) return;
  state.diff = await loadDiff(`/api/features/${feature.id}/diff`);
  state.diffFor = feature.id;
}

function renderPills() {
  const host = document.getElementById("pills");
  const data = state.overview;
  if (!host || !data) return;
  host.innerHTML = [
    pill(data.branch, "info"),
    pill(data.headShort || "no head", "muted"),
    pill(data.sandbox.effective === "docker" ? "docker" : `sandbox ${data.sandbox.effective}`, data.sandbox.effective === "docker" ? "info" : "warn"),
    pill(`prompts ${data.promptsShort || "—"}`, "muted"),
  ].join("");
}

function renderRail() {
  const data = state.overview;
  if (!data) return;
  document.getElementById("rail-meta").innerHTML = `<div><strong>${escapeHtml(data.headShort || "—")}</strong> on ${escapeHtml(data.branch)}</div><div>${data.features.length} features · ${data.runs.length} runs</div>`;
}

function render() {
  const root = document.getElementById("view");
  const data = state.overview;
  if (!data) {
    root.innerHTML = `<p class="empty">Loading the repository…</p>`;
    return;
  }
  if (state.view === "pipeline") root.innerHTML = pipelineHtml(data);
  else if (state.view === "features") root.innerHTML = featuresHtml(data);
  else if (state.view === "compose") root.innerHTML = composeHtml();
  else if (state.view === "approvals") root.innerHTML = approvalsHtml(data);
  else if (state.view === "agents") root.innerHTML = agentsHtml(data);
  else root.innerHTML = sandboxHtml(data);
  bindView(root);
}

function pipelineHtml(data) {
  const run = data.runs[0];
  const stage = run?.stage || "";
  const landed = run?.status === "landed";
  const spec = stage === "need_spec_merge" || (run?.specPrs || []).length > 0;
  return `
    <div class="board">
      ${stageCard("Sanity", "Criteria and an observable contract.", on(stage, ["need_sanity"]))}
      <div class="lanes">
        ${lane("Implementor", "App tree. Blind clone.", on(stage, ["need_plan", "need_approval", "need_execute"]))}
        ${lane("Tester", "tests/ only. Separate sandbox.", on(stage, ["need_plan", "need_approval", "need_execute"]))}
      </div>
      ${stageCard("Verifier", "Merge both branches. Run the full suite.", on(stage, ["need_verify", "need_spec_merge"]))}
      ${stageCard(landed ? "Landed on main" : spec ? "Spec PR loopback" : "Outcome", landed ? "Trailers are on the merge commit." : "A failing suite tightens the feature.", landed || spec)}
    </div>
    ${run ? runCard(run) : `<p class="empty">No run files yet. Features already on main are in the stream.</p>`}
    <div class="split">
      <div>${featureList(data.features.slice().reverse().slice(0, 6), false)}</div>
      <div class="detail"><h2>Latest land</h2>${data.commits[0] ? trailerBlock(data.commits.find((commit) => commit.trailers.verifierResult) || data.commits[0]) : `<p class="empty">No Specstar trailers on this branch yet.</p>`}</div>
    </div>`;
}

function featuresHtml(data) {
  const feature = data.features[Math.min(state.selected, Math.max(0, data.features.length - 1))];
  return `<div class="split"><div class="list">${featureList(data.features, true)}</div><div class="detail" id="feature-detail">${feature ? featureDetail(feature) : `<p class="empty">No features.</p>`}</div></div>`;
}

function composeHtml() {
  const preview = state.preview;
  const coaching = !preview
    ? `<p class="empty">Sanity reviews the draft as you type.</p>`
    : `<div class="coaching ${preview.ok ? "ok" : "bad"}">${preview.ok ? "Clear enough to run." : "Not ready."}${preview.reasons?.length ? `<ul>${preview.reasons.map((reason) => `<li>${escapeHtml(reason)}</li>`).join("")}</ul>` : ""}</div>`;
  return `<form class="form" id="composer">
    <label>Slug<input name="slug" placeholder="tag-filter" required /></label>
    <label>Title<input name="title" placeholder="Filter items by tag" required /></label>
    <label>Observable outcomes<textarea name="criteria" placeholder="One outcome per line. A reviewer can check each without reading the code."></textarea></label>
    <label>Runtime contract<textarea name="contract" placeholder="Name a command, route, or return value in backticks."></textarea></label>
    <label>Anchors<input name="anchors" placeholder="route:GET /items, cmd:specstar status" /></label>
    <label>Supersedes<input name="supersedes" placeholder="0001, 0003" /></label>
    ${coaching}
    <div class="actions"><button class="btn" type="submit">Create and run</button></div>
  </form>`;
}

function approvalsHtml(data) {
  const waiting = data.runs.filter((run) => run.status === "waiting" || run.status === "running");
  const prs = data.specPrs;
  return `
    <p class="empty">Auto-merge when risk is at or below <strong>${escapeHtml(data.config.autoMergeMaxRisk)}</strong>, up to ${data.config.maxAutoRounds} rounds. Manual is the default.</p>
    <div class="split">
      <div>
        <h2>Plans</h2>
        ${waiting.length ? waiting.map((run) => `<article class="item"><div class="row"><h3>${escapeHtml(run.featureId)} ${escapeHtml(run.slug)}</h3>${pill(run.stage, "warn")}</div><p>${escapeHtml(mismatchText(run))}</p><div class="actions"><button class="btn" data-approve="${escapeHtml(run.id)}">Approve</button></div></article>`).join("") : `<p class="empty">Nothing is waiting at a gate.</p>`}
        <h2>Spec PRs</h2>
        ${prs.length ? prs.map((pr) => `<article class="item" data-pr="${escapeHtml(pr.featureId)}/${pr.n}"><div class="row"><h3>${escapeHtml(pr.head)}</h3>${pill(pr.risk, pr.risk === "high" ? "fail" : pr.risk === "medium" ? "warn" : "pass")}${pill(pr.state, pr.state === "merged" ? "pass" : "info")}</div><p>${escapeHtml(pr.target)}</p><p>${escapeHtml(pr.summary || "Verifier suggestion")}</p>${pr.state === "open" ? `<button class="btn" data-merge="${escapeHtml(pr.featureId)}/${pr.n}">Merge</button>` : ""}</article>`).join("") : `<p class="empty">No spec PRs.</p>`}
      </div>
      <div class="detail"><h2>Diff</h2><pre class="diff" id="approval-diff">${diffHtml(state.diff || "Select a spec PR to read the unified diff.")}</pre></div>
    </div>`;
}

function agentsHtml(data) {
  return `<div class="agents">${["sanity", "implementor", "tester", "verifier"].map((name) => {
    const agent = data.config.agents[name];
    const history = data.promptHistory[name] || [];
    const draft = state.prompts[name] ?? "";
    return `<article class="card agent" data-agent="${name}">
      <h3>${name}</h3>
      <label>Model<input data-model value="${escapeHtml(agent.model)}" /></label>
      <label>Runner<select data-runner>${["scripted", "claude", "codex", "opencode"].map((runner) => `<option ${runner === agent.runner ? "selected" : ""}>${runner}</option>`).join("")}</select></label>
      <div class="actions"><button class="btn ghost" data-save-agent="${name}">Save model</button></div>
      <label>Prompt<textarea data-prompt placeholder="Loading prompt…">${escapeHtml(draft)}</textarea></label>
      <div class="actions"><button class="btn" data-save-prompt="${name}">Commit prompt</button></div>
      <ul class="history">${history.slice(0, 5).map((entry) => `<li><span class="sha">${escapeHtml(entry.short)}</span> ${escapeHtml(entry.subject)} ${entry.features.length ? `· features ${escapeHtml(entry.features.join(", "))}` : ""}</li>`).join("") || "<li>No prompt commits yet.</li>"}</ul>
    </article>`;
  }).join("")}</div>`;
}

function sandboxHtml(data) {
  const box = data.sandbox;
  return `<div class="split">
    <div class="card">
      <h3>Mode</h3>
      <p>${pill(box.requested, "info")} requested &nbsp; ${pill(box.effective, box.effective === "docker" ? "pass" : "warn")} effective</p>
      <p>${escapeHtml(box.fallbackReason || "Docker can run the sandbox image.")}</p>
      <h3>Blind clone</h3>
      <ul>${box.blindness.map((line) => `<li><code>${escapeHtml(line)}</code></li>`).join("")}</ul>
      <h3>docker run</h3>
      <pre class="command">${escapeHtml(box.commands.scripted.join(" "))}</pre>
      <p class="empty">One mount, the agent clone at <code>/work</code>. The host repository and the Docker socket are not mounted.</p>
    </div>
    <div class="card">
      <h3>Ownership</h3>
      <table class="bounds"><thead><tr><th>Path</th><th>Owner</th><th>Rule</th></tr></thead><tbody>
        ${box.boundaries.map((item) => `<tr><td><code>${escapeHtml(item.path)}</code></td><td>${escapeHtml(item.owner)}</td><td>${escapeHtml(item.rule)}</td></tr>`).join("")}
      </tbody></table>
    </div>
  </div>`;
}

function bindView(root) {
  root.querySelectorAll("[data-feature]").forEach((node) => {
    node.addEventListener("click", async () => {
      state.selected = Number(node.dataset.feature);
      const feature = state.overview.features[state.selected];
      state.diff = feature?.landed ? await loadDiff(`/api/features/${feature.id}/diff`) : "";
      render();
    });
  });
  root.querySelectorAll("[data-approve]").forEach((node) => node.addEventListener("click", () => act(node, () => fetch(`/api/runs/${node.dataset.approve}/approve`, { method: "POST" }))));
  root.querySelectorAll("[data-merge]").forEach((node) => node.addEventListener("click", () => act(node, () => fetch(`/api/spec-prs/${node.dataset.merge}/merge`, { method: "POST" }))));
  root.querySelectorAll("[data-pr]").forEach((node) => node.addEventListener("click", async () => {
    state.diff = await loadDiff(`/api/spec-prs/${node.dataset.pr}/diff`);
    const slot = document.getElementById("approval-diff");
    if (slot) slot.innerHTML = diffHtml(state.diff);
  }));
  const form = root.querySelector("#composer");
  if (form) {
    form.addEventListener("input", () => preview(form));
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const body = formBody(form);
      await act(form.querySelector("button"), () => fetch("/api/features", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slug: body.slug, title: body.title, body: state.preview?.markdown, supersedes: body.supersedes, start: true }),
      }));
      show("pipeline");
    });
    preview(form);
  }
  root.querySelectorAll("[data-agent]").forEach(async (card) => {
    const name = card.dataset.agent;
    if (state.prompts[name] === undefined) {
      const response = await fetch(`/api/agents/${name}/prompt`);
      const body = await response.json();
      state.prompts[name] = body.content || "";
      const area = card.querySelector("[data-prompt]");
      if (area && !area.value) area.value = state.prompts[name];
    }
    card.querySelector("[data-save-agent]").addEventListener("click", () => act(card.querySelector("[data-save-agent]"), () => fetch(`/api/agents/${name}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: card.querySelector("[data-model]").value, runner: card.querySelector("[data-runner]").value }),
    })));
    card.querySelector("[data-save-prompt]").addEventListener("click", () => act(card.querySelector("[data-save-prompt]"), async () => {
      const content = card.querySelector("[data-prompt]").value;
      const response = await fetch(`/api/agents/${name}/prompt`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content }),
      });
      state.prompts[name] = content;
      return response;
    }));
  });
}

async function preview(form) {
  const body = formBody(form);
  const response = await fetch("/api/features/preview", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  state.preview = await response.json();
  const slot = form.querySelector(".coaching");
  if (!slot) return;
  slot.className = `coaching ${state.preview.ok ? "ok" : "bad"}`;
  slot.innerHTML = `${state.preview.ok ? "Clear enough to run." : "Not ready."}${state.preview.reasons?.length ? `<ul>${state.preview.reasons.map((reason) => `<li>${escapeHtml(reason)}</li>`).join("")}</ul>` : ""}`;
}

function formBody(form) {
  const data = new FormData(form);
  const lines = (name) => String(data.get(name) || "").split("\n").map((line) => line.trim()).filter(Boolean);
  return {
    slug: String(data.get("slug") || ""),
    title: String(data.get("title") || ""),
    criteria: lines("criteria"),
    contract: lines("contract"),
    anchors: String(data.get("anchors") || "").split(",").map((item) => item.trim()).filter(Boolean),
    supersedes: String(data.get("supersedes") || "").split(",").map((item) => item.trim()).filter(Boolean),
  };
}

async function act(button, request) {
  if (state.busy) return;
  state.busy = true;
  if (button) button.disabled = true;
  try {
    const response = await request();
    const body = await response.json();
    if (!response.ok) note(body.error || "request failed");
    await refresh();
  } catch (error) {
    note(error instanceof Error ? error.message : String(error));
  } finally {
    state.busy = false;
    if (button) button.disabled = false;
  }
}

async function loadDiff(url) {
  const response = await fetch(url);
  const body = await response.json();
  return body.diff || body.error || "";
}

function featureList(features, clickable) {
  if (!features.length) return `<p class="empty">No feature files.</p>`;
  return `<div class="list">${features.map((feature, index) => {
    const realIndex = state.overview.features.indexOf(feature);
    return `<button class="item ${clickable && realIndex === state.selected ? "selected" : ""}" ${clickable ? `data-feature="${realIndex}"` : ""}>
      <div class="row"><h3>${escapeHtml(feature.id)} ${escapeHtml(feature.title)}</h3>${pill(feature.status, feature.status === "landed" ? "pass" : feature.status === "failed" ? "fail" : "info")}</div>
      <p>supersedes ${escapeHtml(feature.supersedes.join(", ") || "—")} · <span class="sha">${escapeHtml(feature.landed?.short || "no land commit")}</span></p>
    </button>`;
  }).join("")}</div>`;
}

function featureDetail(feature) {
  const trailers = feature.landed?.trailers || {};
  return `<h2>${escapeHtml(feature.title)}</h2>
    <div class="kv">
      <span>Status</span><b>${escapeHtml(feature.status)}</b>
      <span>Path</span><b>${escapeHtml(feature.path)}</b>
      <span>Revision</span><b>${feature.revision}</b>
      <span>Supersedes</span><b>${escapeHtml(feature.supersedes.join(", ") || "—")}</b>
      <span>Landed</span><b class="sha">${escapeHtml(feature.landed?.sha || "—")}</b>
      <span>Feature</span><b>${escapeHtml(trailers.feature || "—")}</b>
      <span>Feature-Revision</span><b>${escapeHtml(trailers.featureRevision || "—")}</b>
      <span>Prompts-Commit</span><b class="sha">${escapeHtml(trailers.promptsCommit || "—")}</b>
      <span>Specstar-Run</span><b>${escapeHtml(trailers.specstarRun || "—")}</b>
      <span>Implementor-Model</span><b>${escapeHtml(trailers.implementorModel || "—")}</b>
      <span>Tester-Model</span><b>${escapeHtml(trailers.testerModel || "—")}</b>
      <span>Verifier-Result</span><b>${escapeHtml(trailers.verifierResult || "—")}</b>
    </div>
    <div class="md">${markdown(feature.markdown)}</div>
    <h3>Commit diff</h3>
    <pre class="diff">${diffHtml(state.diff || "Open this feature to load the land diff.")}</pre>`;
}

function trailerBlock(commit) {
  const t = commit.trailers;
  return `<p class="sha">${escapeHtml(commit.sha)}</p><p>${escapeHtml(commit.subject)}</p><div class="kv">
    <span>Feature</span><b>${escapeHtml(t.feature || "—")}</b>
    <span>Feature-Revision</span><b>${escapeHtml(t.featureRevision || "—")}</b>
    <span>Prompts-Commit</span><b class="sha">${escapeHtml(t.promptsCommit || "—")}</b>
    <span>Specstar-Run</span><b>${escapeHtml(t.specstarRun || "—")}</b>
    <span>Implementor-Model</span><b>${escapeHtml(t.implementorModel || "—")}</b>
    <span>Tester-Model</span><b>${escapeHtml(t.testerModel || "—")}</b>
    <span>Verifier-Result</span><b>${escapeHtml(t.verifierResult || "—")}</b>
  </div>`;
}

function runCard(run) {
  return `<article class="card"><h3>${escapeHtml(run.id)}</h3><p>${escapeHtml(run.featureId)} ${escapeHtml(run.slug)} · ${escapeHtml(run.status)} · ${escapeHtml(run.stage)} · round ${run.round}</p><p>${escapeHtml(mismatchText(run))}</p></article>`;
}

function mismatchText(run) {
  if (!run.anchorMismatch) return "Plans have not been recorded.";
  if (run.anchorMismatch.match) return "Implementor and tester anchors match.";
  return `Anchor mismatch. Implementor only: ${run.anchorMismatch.onlyImplementor.join(", ") || "—"}. Tester only: ${run.anchorMismatch.onlyTester.join(", ") || "—"}.`;
}

function stageCard(title, copy, active) {
  return `<article class="card ${active ? "on" : ""}"><h3>${escapeHtml(title)}</h3><p>${escapeHtml(copy)}</p></article>`;
}
function lane(title, copy, active) {
  return `<div class="lane ${active ? "on" : ""}"><strong>${escapeHtml(title)}</strong><span>${escapeHtml(copy)}</span></div>`;
}
function on(stage, names) { return names.includes(stage); }

function pill(text, tone) {
  return `<span class="pill ${tone || ""}">${escapeHtml(String(text))}</span>`;
}

function markdown(source) {
  const lines = String(source).replace(/^---[\s\S]*?\n---\n?/, "").split("\n");
  const html = [];
  let list = false;
  const close = () => { if (list) { html.push("</ul>"); list = false; } };
  for (const line of lines) {
    if (line.startsWith("### ")) { close(); html.push(`<h3>${inline(line.slice(4))}</h3>`); }
    else if (line.startsWith("## ")) { close(); html.push(`<h2>${inline(line.slice(3))}</h2>`); }
    else if (line.startsWith("# ")) { close(); html.push(`<h1>${inline(line.slice(2))}</h1>`); }
    else if (line.startsWith("- ")) {
      if (!list) { html.push("<ul>"); list = true; }
      html.push(`<li>${inline(line.slice(2))}</li>`);
    } else if (!line.trim()) close();
    else { close(); html.push(`<p>${inline(line)}</p>`); }
  }
  close();
  return html.join("");
}
function inline(text) {
  return escapeHtml(text).replace(/`([^`]+)`/g, "<code>$1</code>");
}
function diffHtml(text) {
  return String(text).split("\n").map((line) => {
    const kind = line.startsWith("+") && !line.startsWith("+++") ? "add" : line.startsWith("-") && !line.startsWith("---") ? "del" : line.startsWith("@@") ? "hunk" : "";
    return `<div class="${kind}">${escapeHtml(line) || " "}</div>`;
  }).join("");
}
function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
}
function pushEvent(name, data) {
  state.events.unshift({ name, data });
  state.events = state.events.slice(0, 40);
  const list = document.getElementById("events");
  list.innerHTML = state.events.map((event) => `<li><strong>${escapeHtml(event.name)}</strong><div class="mono">${escapeHtml(clipJson(event.data))}</div></li>`).join("");
}
function clipJson(data) {
  const text = typeof data === "string" ? data : JSON.stringify(safeJson(data));
  return text.length > 240 ? `${text.slice(0, 240)}…` : text;
}
function safeJson(data) {
  try { return JSON.parse(data); } catch { return data; }
}
function note(message) {
  pushEvent("error", message);
}
