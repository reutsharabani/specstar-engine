const params = new URLSearchParams(location.search);
const state = {
  view: location.hash.replace("#", "") || "pipeline",
  data: null,
  selected: 0,
  picked: false,
  demo: params.has("demo") ? "plan" : null,
  preview: null,
  tab: "spec",
};

const views = ["pipeline", "features", "compose", "approvals", "agents", "sandbox"];
const titles = {
  pipeline: "Pipeline",
  features: "Features",
  compose: "New feature",
  approvals: "Approvals",
  agents: "Agents",
  sandbox: "Sandbox",
};

document.getElementById("nav").addEventListener("click", (event) => {
  const button = event.target.closest("button");
  if (button) show(button.dataset.view);
});
window.addEventListener("hashchange", () => show(location.hash.replace("#", "") || "pipeline"));
document.getElementById("drawer").addEventListener("click", (event) => {
  if (event.target.id === "drawer" || event.target.closest("[data-close]")) closeDrawer();
});
document.getElementById("modal").addEventListener("click", (event) => {
  if (event.target.id === "modal" || event.target.closest("[data-close]")) closeModal();
});

boot();

async function boot() {
  if (!params.has("shot")) bindEvents();
  await refresh();
  await show(views.includes(state.view) ? state.view : "pipeline");
}

function bindEvents() {
  const source = new EventSource("/api/events");
  const pulse = document.getElementById("pulse");
  source.onopen = () => pulse.className = "led pass";
  source.onerror = () => pulse.className = "led fail";
  for (const name of ["run.phase", "run.waiting", "run.landed", "run.failed", "run.approved", "spec-pr.opened", "spec-pr.merged", "prompt.updated"]) {
    source.addEventListener(name, () => refresh().catch(() => {}));
  }
}

async function refresh() {
  const response = await fetch("/api/overview");
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || "overview failed");
  state.data = body;
  if (!state.picked && body.features?.length) {
    state.selected = body.features.length - 1;
    state.picked = true;
  }
  const meta = document.getElementById("rail-meta");
  if (meta) meta.textContent = `${body.features.length} features`;
  paintTop();
  if (state.view !== "compose") render();
}

async function show(view) {
  state.view = views.includes(view) ? view : "pipeline";
  history.replaceState(null, "", `#${state.view}`);
  for (const button of document.querySelectorAll(".nav button")) {
    button.classList.toggle("active", button.dataset.view === state.view);
  }
  paintTop();
  render();
}

function paintTop() {
  const data = state.data;
  document.getElementById("topbar").innerHTML = `
    <h1>${titles[state.view]}</h1>
    <div class="pills">
      ${data ? pill(data.branch) : ""}
      ${data?.headShort ? shaButton(data.head, data.headShort) : ""}
      ${data ? pill(data.sandbox.effective === "docker" ? "docker" : "local") : ""}
    </div>`;
  bindSha(document.getElementById("topbar"));
}

function render() {
  const root = document.getElementById("view");
  const data = state.data;
  if (!data) {
    root.innerHTML = `<div class="meter"><span class="spin"></span></div>`;
    return;
  }
  if (state.view === "pipeline") root.innerHTML = pipelineHtml(data);
  else if (state.view === "features") root.innerHTML = featuresHtml(data);
  else if (state.view === "compose") root.innerHTML = composeHtml();
  else if (state.view === "approvals") root.innerHTML = approvalsHtml(data);
  else if (state.view === "agents") root.innerHTML = agentsHtml(data);
  else root.innerHTML = sandboxHtml(data);
  bind(root);
}

function pipelineHtml(data) {
  const run = data.runs[0];
  const mode = state.demo || phase(run);
  const step = mode === "landed" || (!state.demo && run?.status === "landed") || (!run && data.features.some((f) => f.status === "landed")) ? 4 : mode === "verify" ? 3 : mode === "plan" ? 2 : 1;
  const total = data.features.length;
  const landed = data.features.filter((f) => f.status === "landed").length;
  const pct = total ? Math.round((landed / total) * 100) : step * 25;
  return `
    <div class="hero">
      <div class="meter" style="flex:1">
        <div class="bar ${state.demo ? "live" : ""}"><i style="width:${state.demo ? step * 25 : pct}%"></i></div>
        <b>${state.demo ? `Step ${step}/4` : `${landed} / ${total}`}</b>
      </div>
      <button class="btn" id="replay" type="button">Replay</button>
    </div>
    <div class="graph" data-mode="${mode}">
      ${node("Sanity", tone("sanity", mode))}
      <div class="flow ${mode === "landed" && !state.demo ? "quiet" : ""}"></div>
      <div class="fork">
        ${lane("Implementor", "app", tone("implementor", mode))}
        ${lane("Tester", "tests/", tone("tester", mode))}
      </div>
      <div class="flow ${mode === "landed" && !state.demo ? "quiet" : ""}"></div>
      ${node("Verifier", tone("verifier", mode))}
      <div class="flow ${mode === "landed" && !state.demo ? "quiet" : ""}"></div>
      ${node(mode === "spec" ? "Spec PR" : "main", tone("main", mode))}
    </div>
    <div class="strip">${[...data.features].reverse().slice(0, 6).map((feature, index) => featureRow(feature, data.features.indexOf(feature))).join("")}</div>`;
}

function featuresHtml(data) {
  return `<div class="timeline">${[...data.features].reverse().map((feature) => {
    const index = data.features.indexOf(feature);
    const bits = feature.status === "landed" ? 4 : feature.status === "waiting" ? 2 : 1;
    return `<button class="tick" data-feature="${index}">
      <span class="led ${ledClass(feature.status)}"></span>
      <b>${escapeHtml(feature.id)}</b>
      <span class="title">${escapeHtml(feature.title)}</span>
      <span class="segs">${[1, 2, 3, 4].map((n) => `<i class="${n <= bits ? "on" : ""}"></i>`).join("")}</span>
      ${feature.landed ? shaButton(feature.landed.sha, feature.landed.short) : `<span class="sha">—</span>`}
    </button>`;
  }).join("")}</div>`;
}

const EXAMPLES = {
  counter: {
    title: "Count by one",
    criteria: "Calling increment(0) returns 1.\nCalling increment(41) returns 42.\nRunning the program with argument 41 prints 42 and exits 0.",
    contract: "Command `node src/counter.mjs 41` prints `42` and exits 0.",
    anchors: "fn:increment, cmd:node src/counter.mjs, out:42",
    supersedes: "",
  },
  trapman: {
    title: "Trap the other player",
    criteria: "Two players move around a maze from one keyboard.\nA snare arms a trap on the floor cell that player is facing.\nThe other player freezes for three of their turns after stepping on that trap.",
    contract: "Command `node src/arena.mjs --demo` exits 0 and its stdout contains `caught=p2`.",
    anchors: "cmd:node src/arena.mjs --demo, out:caught=p2",
    supersedes: "",
  },
};

const CHECKS = [
  ["Title", "Name"],
  ["Outcomes", "Outcomes"],
  ["Contract", "A command"],
  ["Anchors", "An anchor"],
];

function composeHtml() {
  return `<form class="form" id="composer">
    <p class="lede">Write one feature. Two agents who cannot see each other will build it and test it, using only this text. Say what a person can check, and the exact command that proves it.</p>
    <div class="example-row">
      <button class="btn ghost" type="button" data-example="counter">Fill the counter example</button>
      <button class="btn ghost" type="button" data-example="trapman">Fill the maze example</button>
      <a class="btn ghost" href="/help">How to write a feature</a>
    </div>
    <div class="meter"><div class="bar" id="ready"><i style="width:0%"></i></div><b id="ready-label">Empty</b></div>
    <div class="checks" id="checks">
      ${CHECKS.map(([key, label]) => `<span class="check" data-check="${key}"><i class="led idle"></i>${label}</span>`).join("")}
    </div>
    <label>
      <span class="field-name">Name</span>
      <span class="hint">A short name. Specstar turns it into the feature file name. Write "Count by one", not a paragraph.</span>
      <input name="title" placeholder="Count by one" />
    </label>
    <label>
      <span class="field-name">What must be true</span>
      <span class="hint">One outcome per line. A reviewer should be able to check each line without reading the code. "It feels fast" does not count.</span>
      <textarea name="criteria" placeholder="Calling increment(41) returns 42."></textarea>
    </label>
    <label>
      <span class="field-name">How to check it</span>
      <span class="hint">The exact command, function, or page, and the output or status it produces. Put the command in backticks. This is the only thing the test is allowed to call.</span>
      <textarea name="contract" placeholder="Command \`node src/counter.mjs 41\` prints 42 and exits 0."></textarea>
    </label>
    <label>
      <span class="field-name">Shared names</span>
      <span class="hint">Short ids both agents copy before they write anything. Separate them with commas. Take them from the command and the output above, for example cmd:node src/counter.mjs, out:42.</span>
      <input name="anchors" placeholder="cmd:node src/counter.mjs, out:42" />
    </label>
    <label>
      <span class="field-name">Replaces an older feature</span>
      <span class="hint">Leave this empty. Fill it only when this feature changes something an older feature already required. List those ids, such as 0001. Their tests may change. Every other old test must still pass.</span>
      <input name="supersedes" placeholder="Leave empty, or 0001" />
    </label>
    <section class="preview-block">
      <h2>Spec that will be saved</h2>
      <p class="hint">This is the file the agents read. The real feature number is assigned when you start. 0000 here means "not saved yet".</p>
      <pre class="spec-preview" id="spec-preview">The spec appears here as you type.</pre>
      <p class="reasons" id="spec-reasons"></p>
    </section>
    <button class="btn" id="start-feature" type="submit" disabled>Start this feature</button>
    <p class="hint">Start checks that the spec is concrete, then asks each agent for a plan. You approve both plans before any code is written. Open Approvals for that step.</p>
  </form>`;
}

function approvalsHtml(data) {
  const waiting = data.runs.filter((run) => run.status === "waiting");
  const open = data.specPrs.filter((pr) => pr.state === "open");
  if (!waiting.length && !open.length) {
    return `<div class="clear"><span class="led pass"></span><b>All clear</b></div>`;
  }
  return `<div class="cards">
    ${waiting.map((run) => `<article class="card">
      <div class="top"><span class="led run"></span><b>${escapeHtml(run.featureId)}</b>${pill(run.stage)}</div>
      <button class="btn" data-approve="${escapeHtml(run.id)}">Approve</button>
    </article>`).join("")}
    ${data.specPrs.map((pr) => `<article class="card">
      <div class="top"><span class="led ${pr.state === "merged" ? "pass" : "run"}"></span><b>${escapeHtml(pr.featureId)} · ${pr.n}</b>${pill(pr.state)}</div>
      <div class="gauge">${["low", "medium", "high"].map((level) => `<i class="${rank(pr.risk) >= rank(level) ? `on ${level}` : ""}"></i>`).join("")}</div>
      <div class="gauge-labels"><span>LOW</span><span>MED</span><span>HIGH</span></div>
      ${pill(`auto ≤ ${data.config.autoMergeMaxRisk}`)}
      <div class="actions"><button class="btn ghost" data-pr="${pr.featureId}/${pr.n}">Diff</button>${pr.state === "open" ? `<button class="btn" data-merge="${pr.featureId}/${pr.n}">Merge</button>` : ""}</div>
    </article>`).join("")}
  </div>`;
}

function agentsHtml(data) {
  return `<div class="agents">${["sanity", "implementor", "tester", "verifier"].map((name) => {
    const agent = data.config.agents[name];
    const latest = (data.promptHistory[name] || [])[0];
    return `<article class="agent">
      <div class="top"><h3>${name}</h3><span class="led pass"></span></div>
      <div>${pill(agent.runner)} ${pill(agent.model)}</div>
      <div class="bar"><i style="width:${latest ? 100 : 20}%"></i></div>
      ${latest ? shaButton(latest.sha, latest.short) : ""}
      <button class="btn ghost" data-prompt="${name}">Edit prompt</button>
    </article>`;
  }).join("")}</div>`;
}

function sandboxHtml(data) {
  const local = data.sandbox.effective !== "docker";
  const cmd = data.sandbox.commands.scripted.join(" ");
  return `<div class="sand">
    <div class="big"><span class="led ${local ? "run" : "pass"}"></span><b>${local ? "Local" : "Docker"}</b></div>
    <div class="splitbar" aria-label="Ownership"><span class="app">app</span><span class="tests">tests</span></div>
    <div class="checks">
      <span class="pill"><i class="led pass"></i> no .git</span>
      <span class="pill"><i class="led pass"></i> network none</span>
      <span class="pill"><i class="led pass"></i> /work</span>
    </div>
    <button class="chip" id="docker-cmd" type="button">${escapeHtml(cmd.slice(0, 42))}…</button>
  </div>`;
}

function bind(root) {
  root.querySelectorAll("[data-sha]").forEach((node) => node.addEventListener("click", (event) => {
    event.stopPropagation();
    copy(node.dataset.sha);
  }));
  root.querySelectorAll("[data-feature]").forEach((node) => node.addEventListener("click", () => openFeature(Number(node.dataset.feature))));
  root.querySelector("#replay")?.addEventListener("click", replay);
  root.querySelectorAll("[data-approve]").forEach((node) => node.addEventListener("click", () => act(node, () => fetch(`/api/runs/${node.dataset.approve}/approve`, { method: "POST" }))));
  root.querySelectorAll("[data-merge]").forEach((node) => node.addEventListener("click", () => act(node, () => fetch(`/api/spec-prs/${node.dataset.merge}/merge`, { method: "POST" }))));
  root.querySelectorAll("[data-pr]").forEach((node) => node.addEventListener("click", () => openDiff(`/api/spec-prs/${node.dataset.pr}/diff`)));
  root.querySelectorAll("[data-prompt]").forEach((node) => node.addEventListener("click", () => openPrompt(node.dataset.prompt)));
  root.querySelector("#docker-cmd")?.addEventListener("click", () => {
    openSheet("docker run", `<pre class="diff">${escapeHtml(state.data.sandbox.commands.scripted.join(" "))}</pre>`);
  });
  const form = root.querySelector("#composer");
  if (form) {
    const paint = () => paintReadiness(form);
    form.addEventListener("input", paint);
    form.querySelectorAll("[data-example]").forEach((node) => node.addEventListener("click", () => {
      fillExample(form, node.dataset.example);
      paint();
    }));
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (!state.preview?.ok) return;
      const body = formBody(form);
      const button = form.querySelector("#start-feature");
      button.disabled = true;
      try {
        const response = await fetch("/api/features", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...body, body: state.preview.markdown, start: true }),
        });
        if (!response.ok) {
          const payload = await response.json();
          openSheet("Could not start", `<p>${escapeHtml(payload.error || "failed")}</p>`);
          button.disabled = false;
          return;
        }
        await refresh();
        show("pipeline");
      } catch (error) {
        openSheet("Could not start", `<p>${escapeHtml(error.message || "failed")}</p>`);
        button.disabled = false;
      }
    });
    const pending = new URLSearchParams(location.search).get("example");
    if (pending && EXAMPLES[pending]) fillExample(form, pending);
    paint();
  }
}

function fillExample(form, name) {
  const example = EXAMPLES[name];
  if (!example) return;
  form.elements.title.value = example.title;
  form.elements.criteria.value = example.criteria;
  form.elements.contract.value = example.contract;
  form.elements.anchors.value = example.anchors;
  form.elements.supersedes.value = example.supersedes;
}

function replay() {
  const order = ["sanity", "plan", "verify", "spec", "landed"];
  let i = 0;
  state.demo = order[0];
  render();
  const timer = setInterval(() => {
    i += 1;
    if (i >= order.length) {
      clearInterval(timer);
      state.demo = null;
    } else state.demo = order[i];
    if (state.view === "pipeline") render();
  }, 900);
}

async function openFeature(index) {
  state.selected = index;
  state.tab = "spec";
  const feature = state.data.features[index];
  const diff = feature.landed ? (await load(`/api/features/${feature.id}/diff`)).diff : "";
  drawFeature(feature, diff);
}

function drawFeature(feature, diff) {
  const t = feature.landed?.trailers || {};
  const tabs = ["spec", "trailers", "diff"].map((name) => `<button class="${state.tab === name ? "on" : ""}" data-tab="${name}">${name}</button>`).join("");
  const body = state.tab === "trailers"
    ? `<div class="kv">
        ${kv("Feature", t.feature)}
        ${kv("Revision", t.featureRevision)}
        ${kv("Prompts", t.promptsCommit)}
        ${kv("Run", t.specstarRun)}
        ${kv("Implementor", t.implementorModel)}
        ${kv("Tester", t.testerModel)}
        ${kv("Verifier", t.verifierResult)}
      </div>`
    : state.tab === "diff"
      ? `<pre class="diff">${diffHtml(diff || "—")}</pre>`
      : `<div class="md">${markdown(feature.markdown)}</div>`;
  openSheet(`${feature.id}  ${feature.title}`, `<div class="tabs">${tabs}</div>${body}`);
  document.querySelectorAll("[data-tab]").forEach((node) => node.addEventListener("click", () => {
    state.tab = node.dataset.tab;
    drawFeature(feature, diff);
  }));
}

async function openDiff(url) {
  const body = await load(url);
  openSheet("Diff", `<pre class="diff">${diffHtml(body.diff || "—")}</pre>`);
}

async function openPrompt(name) {
  const body = await load(`/api/agents/${name}/prompt`);
  document.getElementById("modal").hidden = false;
  document.getElementById("modal").innerHTML = `<form class="dialog">
    <h2>${escapeHtml(name)}</h2>
    <textarea name="content">${escapeHtml(body.content || "")}</textarea>
    <div class="pills" style="margin-top:12px">
      <button class="btn" type="submit">Commit</button>
      <button class="btn ghost" type="button" data-close>Close</button>
    </div>
  </form>`;
  const form = document.querySelector("#modal form");
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    await act(form.querySelector(".btn"), () => fetch(`/api/agents/${name}/prompt`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: new FormData(form).get("content") }),
    }));
    closeModal();
  });
}

function openSheet(title, body) {
  const drawer = document.getElementById("drawer");
  drawer.hidden = false;
  drawer.innerHTML = `<div class="sheet"><div class="pills" style="justify-content:space-between"><h2>${escapeHtml(title)}</h2><button class="btn ghost" data-close>Close</button></div>${body}</div>`;
}
function closeDrawer() { document.getElementById("drawer").hidden = true; }
function closeModal() { document.getElementById("modal").hidden = true; }

function paintReadiness(form) {
  const body = formBody(form);
  const flags = {
    Title: body.title.trim().length > 1,
    Outcomes: body.criteria.join(" ").trim().length > 20,
    Contract: /`[^`]+`|\b(exit|returns|prints|GET|command)\b/i.test(body.contract.join(" ")),
    Anchors: body.anchors.length > 0,
  };
  const score = Object.values(flags).filter(Boolean).length;
  form.querySelector("#ready i").style.width = `${score * 25}%`;
  form.querySelector("#ready-label").textContent = score === 4 ? "Ready to start" : `${score} of 4 filled`;
  form.querySelectorAll("[data-check]").forEach((node) => {
    node.querySelector(".led").className = `led ${flags[node.dataset.check] ? "pass" : "idle"}`;
  });
  const start = form.querySelector("#start-feature");
  if (start) start.disabled = score < 4;
  clearTimeout(paintReadiness.timer);
  const ticket = (paintReadiness.ticket = (paintReadiness.ticket || 0) + 1);
  paintReadiness.timer = setTimeout(async () => {
    const response = await fetch("/api/features/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (ticket !== paintReadiness.ticket) return;
    state.preview = await response.json();
    const preview = form.querySelector("#spec-preview");
    const reasons = form.querySelector("#spec-reasons");
    const start = form.querySelector("#start-feature");
    if (preview) preview.textContent = state.preview.markdown || "The spec appears here as you type.";
    if (reasons) {
      reasons.textContent = state.preview.ok ? "" : (state.preview.reasons || []).join(" ");
    }
    if (start) start.disabled = !state.preview.ok;
  }, 200);
}

function formBody(form) {
  const data = new FormData(form);
  const lines = (name) => String(data.get(name) || "").split("\n").map((line) => line.trim()).filter(Boolean);
  return {
    slug: slugify(String(data.get("title") || "feature")),
    title: String(data.get("title") || ""),
    criteria: lines("criteria"),
    contract: lines("contract"),
    anchors: String(data.get("anchors") || "").split(",").map((item) => item.trim()).filter(Boolean),
    supersedes: String(data.get("supersedes") || "").split(",").map((item) => item.trim()).filter(Boolean),
  };
}

function node(title, kind) {
  return `<div class="node ${kind}"><div class="top">${glyph(kind)}<b>${title}</b></div><em>${label(kind)}</em><div class="bar ${kind === "run" ? "live" : ""}"><i style="width:${kind === "pass" ? 100 : kind === "run" ? 55 : 8}%"></i></div></div>`;
}
function lane(title, hint, kind) {
  return `<div class="lane ${kind}">${glyph(kind)}<b>${title}</b><span>${hint}</span></div>`;
}
function glyph(kind) {
  if (kind === "run") return `<span class="spin"></span><span class="led run"></span>`;
  if (kind === "fail") return `<span class="led fail"></span>`;
  if (kind === "pass") return `<span class="led pass"></span>`;
  return `<span class="led idle"></span>`;
}
function label(kind) {
  return kind === "run" ? "running" : kind === "fail" ? "failed" : kind === "pass" ? "pass" : "idle";
}
function tone(name, mode) {
  const order = ["sanity", "plan", "verify", "spec", "landed"];
  const here = order.indexOf(mode);
  const mine = name === "sanity" ? 0 : name === "implementor" || name === "tester" ? 1 : name === "verifier" ? 2 : 4;
  if (mode === "landed") return "pass";
  if (mode === "spec" && name === "main") return "run";
  if (mine < here) return "pass";
  if (mine === here) return "run";
  return "idle";
}
function phase(run) {
  if (!run || run.status === "landed") return "landed";
  if (run.status === "failed") return "verify";
  if (run.stage === "need_verify" || run.stage === "need_spec_merge") return run.stage === "need_spec_merge" ? "spec" : "verify";
  if (run.stage === "need_execute" || run.stage === "need_plan" || run.stage === "need_approval") return "plan";
  return "sanity";
}
function featureRow(feature) {
  const bits = feature.status === "landed" ? 4 : feature.status === "waiting" ? 3 : 1;
  return `<button class="row" data-feature="${state.data.features.indexOf(feature)}">
    <span class="led ${ledClass(feature.status)}"></span>
    <b>${escapeHtml(feature.id)}</b>
    <span class="title">${escapeHtml(feature.title)}</span>
    <span class="segs">${[1, 2, 3, 4].map((n) => `<i class="${n <= bits ? "on" : ""}"></i>`).join("")}</span>
    ${feature.landed ? shaButton(feature.landed.sha, feature.landed.short) : `<span class="sha">—</span>`}
  </button>`;
}
function ledClass(status) {
  if (status === "landed") return "pass";
  if (status === "failed") return "fail";
  if (status === "waiting") return "run";
  return "idle";
}
function shaButton(full, short) {
  const chip = String(short || full || "").replace(/\s+/g, "").slice(0, 7);
  return `<span class="sha" data-sha="${escapeHtml(String(full || "").trim())}" title="${escapeHtml(String(full || "").trim())}">${escapeHtml(chip)}</span>`;
}
function pill(text) { return `<span class="pill">${escapeHtml(text)}</span>`; }
function rank(level) { return { low: 1, medium: 2, high: 3 }[level] || 0; }
function kv(name, value) { return `<span>${name}</span><b>${escapeHtml(value || "—")}</b>`; }
function bindSha(root) {
  root?.querySelectorAll("[data-sha]").forEach((node) => node.addEventListener("click", (event) => {
    event.stopPropagation();
    copy(node.dataset.sha);
  }));
}
function copy(value) { navigator.clipboard?.writeText(value).catch(() => {}); }
async function load(url) {
  const response = await fetch(url);
  return response.json();
}
async function act(button, request) {
  if (button) button.disabled = true;
  try {
    const response = await request();
    if (!response.ok) {
      const body = await response.json();
      openSheet("Error", `<p>${escapeHtml(body.error || "failed")}</p>`);
    }
    await refresh();
  } finally {
    if (button) button.disabled = false;
  }
}
function slugify(title) {
  return title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "feature";
}
function markdown(source) {
  return String(source).replace(/^---[\s\S]*?\n---\n?/, "").split("\n").map((line) => {
    if (line.startsWith("## ")) return `<h2>${inline(line.slice(3))}</h2>`;
    if (line.startsWith("# ")) return `<h1>${inline(line.slice(2))}</h1>`;
    if (line.startsWith("- ")) return `<p>• ${inline(line.slice(2))}</p>`;
    return line.trim() ? `<p>${inline(line)}</p>` : "";
  }).join("");
}
function inline(text) { return escapeHtml(text).replace(/`([^`]+)`/g, "<code>$1</code>"); }
function diffHtml(text) {
  return String(text).split("\n").map((line) => {
    const kind = line.startsWith("+") && !line.startsWith("+++") ? "add" : line.startsWith("-") && !line.startsWith("---") ? "del" : line.startsWith("@@") ? "hunk" : "";
    return `<div class="${kind}">${escapeHtml(line) || " "}</div>`;
  }).join("");
}
function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
}
