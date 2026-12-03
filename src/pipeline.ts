import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { checkOllama, ollamaTag, type OllamaCheck } from "./ollama.js";
import { commitWorktree, diffAgainstCommit, exportAgentTree, type AgentTree } from "./worktree.js";
import {
  AGENT_NAMES,
  defaultConfig,
  isAgentName,
  loadConfig,
  saveConfig,
  type AgentName,
  type Config,
  type Preset,
  type Risk,
  type RunnerKind,
} from "./config.js";
import { checkFeatureContract, overlayFrontmatter } from "./frontmatter.js";
import {
  commitFileOnRef,
  commitFeatureRevision,
  compareAnchors,
  createFeature,
  featureAnchors,
  featureRef,
  loadFeature,
  rawFeaturePath,
  rawRef,
  type AnchorReport,
  type FeatureDoc,
} from "./feature.js";
import {
  branchName,
  commitPaths,
  ensureIdentity,
  git,
  hasGit,
  headSha,
  listRefs,
  porcelain,
  promptsCommit,
  revParse,
  updateRef,
} from "./git.js";
import { runBlackboxSuite, type SuiteResult } from "./manifest.js";
import {
  checkImplementorPaths,
  checkSupersedes,
  checkTesterPaths,
  ownershipError,
} from "./ownership.js";
import { DEFAULT_PROMPTS } from "./prompts.js";
import { composePrompt, createRunner, type AgentResult, type PhaseName } from "./runners.js";
import { createSandbox, DOCKER_REQUIRED, dockerAvailable, unsafeLocalRequested, warnUnsafeLocal, type Sandbox } from "./sandbox.js";
import { nowIso, shortId, SpecstarError, writeJson } from "./util.js";

export interface CloneRecord {
  agent: string;
  phase: string;
  round: number;
  path: string;
  cloneCommand: string[];
  base: string;
  head: string;
  remotes: string[];
  refs: string[];
  sandboxMode: "docker" | "local";
  sandboxPort: number;
  echoedPort?: string;
  fallbackReason?: string;
}

export interface SpecPrRecord {
  featureId: string;
  n: number;
  risk: Risk;
  target: string;
  head: string;
  baseSha: string;
  headSha: string;
  state: "open" | "merged" | "rejected";
  summary: string;
  round: number;
}

export interface RejectedCase {
  id: string;
  line: string;
  anchors: string[];
}

/** Why a run did not land. Shown as the red Rejected state on the pipeline stepper. */
export interface Rejection {
  kind: "sanity" | "ownership" | "verify";
  step: "sanity" | "implement" | "test" | "verify";
  summary: string;
  failed?: RejectedCase[];
  risk?: Risk;
  paths?: string[];
  agent?: string;
  specPr?: number;
  dismissed?: boolean;
}

export interface RewriteRecord {
  mode: "modify" | "off";
  rawRef?: string;
  rawSha?: string;
  rewritten: boolean;
  note?: string;
}

export interface RunEvent {
  id: number;
  type: string;
  ts: string;
  data: unknown;
}

export interface RunState {
  id: string;
  featureId: string;
  slug: string;
  title: string;
  featurePath: string;
  round: number;
  revision: number;
  stage:
    | "need_sanity"
    | "need_plan"
    | "need_approval"
    | "need_execute"
    | "need_verify"
    | "need_spec_merge"
    | "done"
    | "failed";
  status: "running" | "waiting" | "landed" | "failed";
  anchorMismatch: AnchorReport | null;
  clones: CloneRecord[];
  specPrs: SpecPrRecord[];
  autoMerges: number;
  models: Record<AgentName, string>;
  runners: Record<AgentName, RunnerKind>;
  promptsCommit: string;
  implRef?: string;
  testRef?: string;
  verifyRef?: string;
  mergeCommit?: string;
  error?: { code: string; message: string; paths?: string[] };
  testRuns: Array<{
    round: number;
    ok: boolean;
    output: string;
    cases?: Array<{ id: string; feature: string; ok: boolean; anchors: string[]; line: string }>;
  }>;
  rejection?: Rejection;
  rewrite?: RewriteRecord;
  events: RunEvent[];
  createdAt: string;
  updatedAt: string;
}

export type Emit = (type: string, data: unknown) => void;

const RISK_RANK: Record<"none" | Risk, number> = { none: 0, low: 1, medium: 2, high: 3 };

export async function initRepo(repo: string, opts: { force?: boolean; sample?: boolean; preset?: Preset } = {}): Promise<{ commit: string; created: boolean }> {
  await mkdir(repo, { recursive: true });
  await mkdir(join(repo, ".specstar"), { recursive: true });
  if (!(await hasGit(repo))) {
    await git(repo, ["init", "-b", "main"]);
  }
  const current = await branchName(repo);
  if (!current || current === "HEAD") {
    await git(repo, ["checkout", "-B", "main"]);
  }
  await ensureIdentity(repo);
  const existing = await promptsCommit(repo);
  if (existing && !opts.force) {
    return { commit: existing, created: false };
  }
  const config = defaultConfig(opts.preset ?? "ollama");
  await saveConfig(repo, config);
  await mkdir(join(repo, ".specstar", "prompts"), { recursive: true });
  for (const name of AGENT_NAMES) {
    await writeFile(join(repo, ".specstar", "prompts", `${name}.md`), DEFAULT_PROMPTS[name]);
  }
  const paths = [".specstar/config.toml", ".gitignore", ...AGENT_NAMES.map((name) => `.specstar/prompts/${name}.md`)];
  if (opts.sample !== false) {
    const { SAMPLE_FEATURE, SAMPLE_FEATURE_PATH } = await import("./sample-feature.js");
    await mkdir(join(repo, "features"), { recursive: true });
    await writeFile(join(repo, SAMPLE_FEATURE_PATH), SAMPLE_FEATURE);
    paths.push(SAMPLE_FEATURE_PATH);
  }
  await ensureGitignore(repo);
  const commit = await commitPaths(
    repo,
    paths,
    "specstar: initialize prompts and config\n",
  );
  return { commit, created: true };
}

export async function setAgent(
  repo: string,
  name: string,
  patch: { model?: string; runner?: RunnerKind },
): Promise<{ commit: string }> {
  if (!isAgentName(name)) throw new SpecstarError(`unknown agent '${name}'`, "unknown_agent");
  const config = await loadConfig(repo);
  if (patch.model) config.agents[name].model = patch.model;
  if (patch.runner) {
    if (!["scripted", "claude", "codex", "opencode"].includes(patch.runner)) {
      throw new SpecstarError(`unknown runner '${patch.runner}'`, "invalid_config");
    }
    config.agents[name].runner = patch.runner;
  }
  await saveConfig(repo, config);
  const commit = await commitPaths(
    repo,
    [".specstar/config.toml"],
    `specstar: configure ${name} agent\n\nAgent: ${name}\nRunner: ${config.agents[name].runner}\nModel: ${config.agents[name].model}\n`,
  );
  return { commit };
}

export async function setPrompt(repo: string, name: string, content: string): Promise<{ commit: string }> {
  if (!isAgentName(name)) throw new SpecstarError(`unknown agent '${name}'`, "unknown_agent");
  const config = await loadConfig(repo);
  const relative = config.agents[name].prompt;
  await mkdir(join(repo, relative, ".."), { recursive: true });
  await writeFile(join(repo, relative), content.endsWith("\n") ? content : `${content}\n`);
  const commit = await commitPaths(
    repo,
    [relative],
    `specstar: update ${name} prompt\n\nAgent: ${name}\n`,
  );
  return { commit };
}

export async function readPrompt(repo: string, name: string): Promise<string> {
  if (!isAgentName(name)) throw new SpecstarError(`unknown agent '${name}'`, "unknown_agent");
  const config = await loadConfig(repo);
  return readFile(join(repo, config.agents[name].prompt), "utf8");
}

const inflight = new Map<string, Promise<RunState>>();

export async function launchFeature(
  repo: string,
  featureId: string,
  opts: { wait: boolean; emit?: Emit },
): Promise<RunState> {
  const run = await withLock(repo, async () => {
    const config = await loadConfig(repo);
    const feature = await loadFeature(repo, featureId);
    const prompts = await promptsCommit(repo);
    if (!prompts) throw new SpecstarError("prompts are not committed", "prompts_missing");
    const created = newRun(feature, await withEffectiveAgents(config), prompts);
    await saveRun(repo, created);
    emitEvent(created, "run.started", { featureId, round: created.round }, opts.emit);
    return created;
  });
  const work = track(run.id, withLock(repo, () => advance(repo, run, opts.emit)));
  if (opts.wait) return work;
  void work.catch(async (error) => {
    run.status = "failed";
    run.stage = "failed";
    run.error = errorShape(error);
    await saveRun(repo, run);
  });
  return structuredClone(run);
}

export async function approveRun(repo: string, runId: string | undefined, emit?: Emit): Promise<RunState> {
  const hinted = runId ? await readRun(repo, runId) : await resolveRun(repo, undefined);
  const pending = inflight.get(hinted.id);
  if (pending) await pending;
  return withLock(repo, async () => {
    const run = await resolveRun(repo, runId ?? hinted.id);
    if (run.stage === "need_approval") {
      emitEvent(run, "run.approved", { gate: "plan", round: run.round }, emit);
      run.stage = "need_execute";
      await saveRun(repo, run);
      return advance(repo, run, emit);
    }
    if (run.stage === "need_spec_merge") {
      const open = [...run.specPrs].reverse().find((item) => item.state === "open");
      if (!open) throw new SpecstarError("no open spec PR to merge", "spec_pr_missing");
      await mergeSpecPr(repo, run, open, emit);
      run.round += 1;
      run.stage = "need_sanity";
      run.anchorMismatch = null;
      run.rejection = undefined;
      await saveRun(repo, run);
      return advance(repo, run, emit);
    }
    throw new SpecstarError(`run ${run.id} is ${run.status} (${run.stage}) and has nothing to approve`, "not_waiting");
  });
}

function track(runId: string, promise: Promise<RunState>): Promise<RunState> {
  inflight.set(runId, promise);
  const wrapped = promise.finally(() => {
    if (inflight.get(runId) === wrapped) inflight.delete(runId);
  });
  inflight.set(runId, wrapped);
  return wrapped;
}

export async function getRun(repo: string, runId: string): Promise<RunState> {
  return readRun(repo, runId);
}

export async function listRuns(repo: string): Promise<RunState[]> {
  const dir = join(repo, ".specstar", "runs");
  let names: string[] = [];
  try {
    names = (await readdir(dir)).filter((name) => name.endsWith(".json"));
  } catch {
    return [];
  }
  const runs = await Promise.all(names.map((name) => readRun(repo, name.replace(/\.json$/, ""))));
  return runs.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}

export { createFeature, loadFeature };

async function advance(repo: string, run: RunState, emit?: Emit): Promise<RunState> {
  try {
    while (true) {
      run.status = "running";
      await saveRun(repo, run);
      if (run.stage === "need_sanity") {
        const ok = await doSanity(repo, run, emit);
        if (!ok) return run;
        run.stage = "need_plan";
        continue;
      }
      if (run.stage === "need_plan") {
        await doPlan(repo, run, emit);
        run.stage = "need_approval";
        await saveRun(repo, run);
        const config = await loadConfig(repo);
        emitEvent(
          run,
          "run.waiting",
          { gate: "plan", round: run.round, anchorMismatch: run.anchorMismatch },
          emit,
        );
        if (config.autoApprovePlans) {
          emitEvent(run, "run.approved", { gate: "plan", round: run.round, auto: true }, emit);
          run.stage = "need_execute";
          continue;
        }
        run.status = "waiting";
        await saveRun(repo, run);
        return run;
      }
      if (run.stage === "need_execute") {
        const ok = await doExecute(repo, run, emit);
        if (!ok) return run;
        run.stage = "need_verify";
        continue;
      }
      if (run.stage === "need_verify") {
        const passed = await doVerify(repo, run, emit);
        if (passed) return run;
        if ((run.stage as RunState["stage"]) === "failed") return run;
        const opened = run.specPrs[run.specPrs.length - 1];
        const config = await loadConfig(repo);
        if (opened && canAutoMerge(config, run, opened.risk)) {
          await mergeSpecPr(repo, run, opened, emit);
          run.autoMerges += 1;
          run.rejection = undefined;
          run.round += 1;
          run.stage = "need_sanity";
          run.anchorMismatch = null;
          await saveRun(repo, run);
          continue;
        }
        run.stage = "need_spec_merge";
        run.status = "waiting";
        emitEvent(run, "run.waiting", { gate: "spec", round: run.round, specPr: opened }, emit);
        await saveRun(repo, run);
        return run;
      }
      return run;
    }
  } catch (error) {
    run.status = "failed";
    run.stage = "failed";
    run.error = errorShape(error);
    emitEvent(run, "run.failed", run.error, emit);
    await saveRun(repo, run);
    return run;
  }
}

async function doSanity(repo: string, run: RunState, emit?: Emit): Promise<boolean> {
  emitEvent(run, "run.phase", { phase: "sanity", status: "started", round: run.round }, emit);
  const feature = await loadFeature(repo, run.featureId);
  run.revision = feature.revision;
  let structural = checkFeatureContract(feature.markdown);
  const agent = await runAgent(repo, run, "sanity", "sanity", emit);
  const mode = effectiveRewrite(await loadConfig(repo), feature);
  if (!run.rewrite) run.rewrite = { mode, rewritten: false };
  if (mode === "modify" && agent.result.ok && agent.result.rewrittenSpec) {
    const done = await applyRewrite(repo, run, feature, agent.result.rewrittenSpec, structural.ok, emit);
    if (done) {
      structural = { ok: true, reasons: [] };
      run.revision = (await loadFeature(repo, run.featureId)).revision;
    }
  }
  if (!structural.ok || !agent.result.ok) {
    const reasons = [
      ...structural.reasons,
      ...(!agent.result.ok && agent.result.summary ? [agent.result.summary] : []),
    ];
    run.status = "failed";
    run.stage = "failed";
    run.error = {
      code: "sanity_failed",
      message: `sanity check failed for feature ${feature.id}: ${reasons.join("; ")}`,
    };
    run.rejection = { kind: "sanity", step: "sanity", summary: reasons.join("; ").slice(0, 600) };
    emitEvent(run, "run.failed", run.error, emit);
    await saveRun(repo, run);
    return false;
  }
  emitEvent(run, "run.phase", { phase: "sanity", status: "passed", round: run.round }, emit);
  await saveRun(repo, run);
  return true;
}

export function effectiveRewrite(config: Config, feature: FeatureDoc): "modify" | "off" {
  return feature.rewrite ?? config.specRewrite;
}

/**
 * The sanity step is the only writer of features/. It keeps the raw text as a reference ref
 * (never on main, so agents never see it) and moves the feature ref to the rewritten spec.
 */
async function applyRewrite(
  repo: string,
  run: RunState,
  feature: FeatureDoc,
  proposed: string,
  rawWasValid: boolean,
  emit?: Emit,
): Promise<boolean> {
  const skip = async (note: string): Promise<boolean> => {
    run.rewrite = { mode: "modify", rewritten: false, note };
    emitEvent(run, "spec.rewrite_skipped", { note }, emit);
    return false;
  };
  const existing = (await git(repo, ["rev-parse", "--verify", rawRef(feature.id)], { allowFail: true })).stdout.trim();
  if (existing) return skip("already rewritten");
  const candidate = overlayFrontmatter(proposed, {
    id: feature.id,
    slug: feature.slug,
    revision: feature.revision,
    supersedes: feature.supersedes,
    ...(feature.rewrite ? { rewrite: feature.rewrite } : {}),
  });
  const check = checkFeatureContract(candidate);
  if (!check.ok) return skip(`rewrite is not a valid feature: ${check.reasons.join("; ")}`);
  const before = new Set(featureAnchors(feature.markdown));
  const after = new Set(featureAnchors(candidate));
  if (before.size > 0 && ([...before].some((a) => !after.has(a)) || [...after].some((a) => !before.has(a)))) {
    return skip("rewrite changed the anchors");
  }
  void rawWasValid;
  const rawSha = await commitFileOnRef(
    repo,
    rawRef(feature.id),
    null,
    rawFeaturePath(feature.id, feature.slug),
    feature.markdown,
    `specstar: keep raw spec ${feature.id}\n\nFeature: ${feature.id}\nSpec-Rewrite: raw\n`,
  );
  await commitFeatureRevision(
    repo,
    feature,
    candidate,
    `specstar: rewrite spec ${feature.id} into Specstar structure\n\nFeature: ${feature.id}\nSpec-Rewrite: modify\nSpec-Raw: ${rawSha}\n`,
  );
  run.rewrite = { mode: "modify", rawRef: rawRef(feature.id), rawSha, rewritten: true };
  emitEvent(run, "spec.rewritten", { rawSha, rawRef: rawRef(feature.id) }, emit);
  return true;
}

export async function dismissSpecPr(repo: string, selector: { runId?: string; featureId?: string }, emit?: Emit): Promise<RunState> {
  const runs = await listRuns(repo);
  const hinted = selector.runId
    ? runs.find((item) => item.id === selector.runId)
    : runs.find((item) => item.featureId === selector.featureId && item.stage === "need_spec_merge");
  if (!hinted) throw new SpecstarError("no run is waiting on a spec PR", "spec_pr_missing");
  const pending = inflight.get(hinted.id);
  if (pending) await pending;
  return withLock(repo, async () => {
    const run = await readRun(repo, hinted.id);
    const open = [...run.specPrs].reverse().find((item) => item.state === "open");
    if (run.stage !== "need_spec_merge" || !open) {
      throw new SpecstarError("no open spec PR to dismiss", "spec_pr_missing");
    }
    open.state = "rejected";
    await writeJson(specPrPath(repo, open.featureId, open.n), open);
    run.status = "failed";
    run.stage = "failed";
    run.error = { code: "spec_pr_rejected", message: `spec PR ${open.featureId}/${open.n} was dismissed; the feature did not land` };
    if (run.rejection) run.rejection.dismissed = true;
    emitEvent(run, "spec-pr.rejected", { ...open }, emit);
    await saveRun(repo, run);
    return run;
  });
}

async function doPlan(repo: string, run: RunState, emit?: Emit): Promise<void> {
  emitEvent(run, "run.phase", { phase: "plan", status: "started", round: run.round }, emit);
  const [implementorPort, testerPort] = [await allocatePort(), await allocatePort()];
  const [implementor, tester] = await Promise.all([
    runAgent(repo, run, "implementor", "plan", emit, implementorPort),
    runAgent(repo, run, "tester", "plan", emit, testerPort),
  ]);
  const feature = await loadFeature(repo, run.featureId);
  run.anchorMismatch = compareAnchors(feature.markdown, implementor.result.anchors, tester.result.anchors);
  emitEvent(run, "anchor.report", run.anchorMismatch, emit);
  emitEvent(run, "run.phase", { phase: "plan", status: "finished", round: run.round }, emit);
  await saveRun(repo, run);
}

async function doExecute(repo: string, run: RunState, emit?: Emit): Promise<boolean> {
  emitEvent(run, "run.phase", { phase: "execute", status: "started", round: run.round }, emit);
  const feature = await loadFeature(repo, run.featureId);
  const [implementorPort, testerPort] = [await allocatePort(), await allocatePort()];
  const [implementor, tester] = await Promise.all([
    runAgent(repo, run, "implementor", "execute", emit, implementorPort),
    runAgent(repo, run, "tester", "execute", emit, testerPort),
  ]);
  const implOk = await acceptAgentCommit(repo, run, feature, "implementor", implementor.clone, emit);
  if (!implOk) return false;
  const testOk = await acceptAgentCommit(repo, run, feature, "tester", tester.clone, emit);
  if (!testOk) return false;
  emitEvent(run, "run.phase", { phase: "execute", status: "accepted", round: run.round }, emit);
  await saveRun(repo, run);
  return true;
}

async function acceptAgentCommit(
  repo: string,
  run: RunState,
  feature: FeatureDoc,
  agent: "implementor" | "tester",
  clone: CloneRecord,
  emit?: Emit,
): Promise<boolean> {
  const changes = await diffAgainstCommit(repo, clone.base, clone.path);
  if (changes.length === 0) {
    return failRun(repo, run, {
      code: "agent_empty",
      message: `${agent} produced no changes for feature ${feature.id}`,
    }, emit);
  }
  const paths = changes.map((change) => change.path);
  const statuses = changes.map((change) => `${change.status}\t${change.path}`);
  const rules = (await loadConfig(repo)).ownership;
  const violations =
    agent === "implementor"
      ? checkImplementorPaths(paths, rules.implementorForbidden)
      : checkTesterPaths(paths, rules.testerRoot);
  if (agent === "tester" && violations.length === 0) {
    violations.push(
      ...(await checkSupersedes({
        repo,
        baseSha: clone.base,
        headSha: clone.base,
        headRoot: clone.path,
        statuses,
        featureId: feature.id,
        supersedes: feature.supersedes,
      })),
    );
  }
  if (violations.length > 0) {
    const error = ownershipError(agent, violations);
    run.rejection = {
      kind: "ownership",
      step: agent === "implementor" ? "implement" : "test",
      agent,
      paths: violations.map((item) => item.path),
      summary: error.message.slice(0, 400),
    };
    return failRun(repo, run, {
      code: error.code,
      message: error.message,
      paths: violations.map((item) => item.path),
    }, emit);
  }
  const ref =
    agent === "implementor"
      ? `refs/specstar/impl/${feature.id}/${run.round}`
      : `refs/specstar/test/${feature.id}/${run.round}`;
  const sha = await commitWorktree(
    repo,
    clone.base,
    clone.path,
    `specstar: ${agent} ${feature.id}\n`,
  );
  await updateRef(repo, ref, sha);
  clone.head = sha;
  if (agent === "implementor") run.implRef = ref;
  else run.testRef = ref;
  await saveRun(repo, run);
  return true;
}

async function doVerify(repo: string, run: RunState, emit?: Emit): Promise<boolean> {
  emitEvent(run, "run.phase", { phase: "verify", status: "started", round: run.round }, emit);
  if (!run.implRef || !run.testRef) {
    return failRun(repo, run, { code: "verify_missing_refs", message: "implementor or tester ref is missing" });
  }
  const config = await loadConfig(repo);
  const feature = await loadFeature(repo, run.featureId);
  run.revision = feature.revision;
  const port = await allocatePort();
  const selection = await selectSandbox();
  emitEvent(run, "sandbox.selected", { agent: "verifier", phase: "verify", ...selection, port }, emit);
  const base = await revParse(repo, config.baseBranch);
  const implSha = await revParse(repo, run.implRef);
  const testSha = await revParse(repo, run.testRef);
  const implMerged = await mergeCommits(repo, base, implSha, `specstar: merge implementor ${feature.id}`);
  if (!implMerged) {
    return failRun(repo, run, {
      code: "branch_overlap",
      message: "implementor tree did not merge cleanly",
    });
  }
  const testMerged = await mergeCommits(repo, implMerged, testSha, `specstar: merge tester ${feature.id}`);
  if (!testMerged) {
    return failRun(repo, run, {
      code: "branch_overlap",
      message: "tester tree did not merge cleanly",
    });
  }
  const dest = join(repo, ".specstar", "work", run.id, `verify-r${run.round}`);
  const exported = await exportAgentTree(repo, testMerged, dest);
  await mkdir(join(dest, "features"), { recursive: true });
  await writeFile(join(dest, feature.path), feature.markdown);
  const featureChanges = await diffAgainstCommit(repo, testMerged, dest);
  const candidate = featureChanges.length
    ? await commitWorktree(
        repo,
        testMerged,
        dest,
        `specstar: include feature ${feature.id}\n\nFeature: ${feature.id}\n`,
      )
    : testMerged;
  const suite = await runBlackboxSuite(dest, config.testTimeoutMs);
  run.testRuns.push({
    round: run.round,
    ok: suite.ok,
    output: suite.output.slice(0, 8000),
    cases: suite.cases.map((item) => ({
      id: item.id,
      feature: item.feature,
      ok: item.ok,
      anchors: item.anchors,
      line: item.ok ? "" : oneLine(item.output),
    })),
  });
  const cloneRecord = await rememberClone(run, {
    agent: "verifier",
    phase: "verify",
    round: run.round,
    tree: exported,
    head: candidate,
    sandboxMode: selection.mode,
    sandboxPort: port,
    fallbackReason: selection.fallbackReason,
  });
  if (suite.ok) {
    const sandbox = await createSandbox({
      mode: selection.mode,
      port,
      cloneDir: dest,
      dockerAvailable: selection.dockerAvailable,
      fallbackReason: selection.fallbackReason,
      network: config.network,
      egressHosts: config.egressHosts,
      ollamaUrl: config.ollamaUrl,
    });
    const verdict = await runPreparedAgent(repo, run, feature, "verifier", "verify", sandbox, suite);
    cloneRecord.echoedPort = verdict.sandboxPort;
    if (verdict.sandboxPort && verdict.sandboxPort !== String(port)) {
      throw new SpecstarError(
        `sandbox port mismatch for verifier: injected ${port}, process saw ${verdict.sandboxPort}`,
        "sandbox_port",
      );
    }
    const verifyRef = `refs/specstar/verify/${feature.id}/${run.round}`;
    await updateRef(repo, verifyRef, candidate);
    run.verifyRef = verifyRef;
    cloneRecord.head = candidate;
    await land(repo, run, feature, verifyRef, emit);
    return true;
  }

  const sandbox = await createSandbox({
    mode: selection.mode,
    port,
    cloneDir: dest,
    dockerAvailable: selection.dockerAvailable,
    fallbackReason: selection.fallbackReason,
    network: config.network,
    egressHosts: config.egressHosts,
    ollamaUrl: config.ollamaUrl,
  });
  const verdict = await runPreparedAgent(repo, run, feature, "verifier", "verify", sandbox, suite);
  cloneRecord.echoedPort = verdict.sandboxPort;
  const risk = verdict.risk ?? "high";
  const suggestion =
    verdict.specSuggestion ??
    `${feature.markdown.trim()}\n\n## Verifier notes\n\n${suite.output.slice(0, 2000)}\n`;
  await openSpecPr(repo, run, feature, risk, suggestion, verdict.summary || suite.output.slice(0, 500), emit);
  const failed = suite.cases.filter((item) => !item.ok);
  run.rejection = {
    kind: "verify",
    step: "verify",
    summary: (verdict.summary || (failed.length ? "" : suite.output)).slice(0, 400),
    risk,
    specPr: run.specPrs[run.specPrs.length - 1]?.n,
    failed: failed.map((item) => ({ id: item.id, line: oneLine(item.output), anchors: item.anchors })),
  };
  await saveRun(repo, run);
  return false;
}

/** One readable line from a failing case: expected vs got when the output shows both. */
export function oneLine(output: string): string {
  const lines = output.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.length === 0) return "no output";
  const pick = (re: RegExp) => lines.find((line) => re.test(line));
  const want = pick(/expected/i);
  const got = pick(/\b(got|actual|received|but was)\b/i);
  const text = want && got && want !== got ? `${want} · ${got}` : (want ?? pick(/error|fail|not ok|mismatch/i) ?? lines[lines.length - 1]);
  return text.length > 160 ? `${text.slice(0, 159)}…` : text;
}

async function land(
  repo: string,
  run: RunState,
  feature: FeatureDoc,
  verifyRef: string,
  emit?: Emit,
): Promise<void> {
  const config = await loadConfig(repo);
  const branch = await branchName(repo);
  if (branch !== config.baseBranch) {
    throw new SpecstarError(
      `refusing to land onto '${branch}'. Checkout ${config.baseBranch} with a clean worktree.`,
      "dirty_base",
    );
  }
  const dirty = await porcelain(repo);
  if (dirty.trim()) {
    throw new SpecstarError("working tree is dirty; refusing to land the feature", "dirty_base");
  }
  const prompts = (await promptsCommit(repo)) ?? run.promptsCommit;
  const message = [
    `specstar: land ${feature.id} ${feature.slug}`,
    "",
    `Feature: ${feature.id}`,
    `Feature-Revision: ${feature.revision}`,
    `Prompts-Commit: ${prompts}`,
    `Specstar-Run: ${run.id}`,
    `Implementor-Model: ${run.models.implementor}`,
    `Tester-Model: ${run.models.tester}`,
    `Spec-Rewrite: ${run.rewrite?.rewritten ? "modify" : "off"}`,
    `Verifier-Result: pass`,
    "",
  ].join("\n");
  await git(repo, ["merge", "--no-ff", "--no-edit", "-m", message, verifyRef]);
  run.mergeCommit = (await headSha(repo)) ?? undefined;
  run.promptsCommit = prompts;
  run.status = "landed";
  run.stage = "done";
  emitEvent(run, "run.landed", { mergeCommit: run.mergeCommit, featureId: feature.id, revision: feature.revision }, emit);
  await saveRun(repo, run);
}

async function openSpecPr(
  repo: string,
  run: RunState,
  feature: FeatureDoc,
  risk: Risk,
  suggestion: string,
  summary: string,
  emit?: Emit,
): Promise<void> {
  const rewritten = overlayFrontmatter(suggestion, {
    id: feature.id,
    slug: feature.slug,
    title: feature.title,
    revision: feature.revision + 1,
    supersedes: feature.supersedes,
  });
  const check = checkFeatureContract(rewritten);
  if (!check.ok) {
    throw new SpecstarError(
      `verifier spec suggestion is not a valid feature: ${check.reasons.join("; ")}`,
      "invalid_spec_suggestion",
    );
  }
  const existing = await listRefs(repo, `refs/specstar/suggest/${feature.id}`);
  const n = existing.length + 1;
  const head = `refs/specstar/suggest/${feature.id}/${n}`;
  const headSha = await commitFileOnRef(
    repo,
    head,
    feature.sha,
    feature.path,
    rewritten,
    [
      `specstar: suggest revision ${feature.revision + 1} for feature ${feature.id}`,
      "",
      `Risk: ${risk}`,
      `Spec-PR: ${n}`,
      `Target: ${feature.ref}`,
      "",
    ].join("\n"),
  );
  const record: SpecPrRecord = {
    featureId: feature.id,
    n,
    risk,
    target: feature.ref,
    head,
    baseSha: feature.sha,
    headSha,
    state: "open",
    summary: summary.slice(0, 2000),
    round: run.round,
  };
  run.specPrs.push(record);
  await writeJson(specPrPath(repo, feature.id, n), record);
  emitEvent(run, "spec-pr.opened", record, emit);
  await saveRun(repo, run);
}

async function mergeSpecPr(repo: string, run: RunState, record: SpecPrRecord, emit?: Emit): Promise<void> {
  const parent = (await git(repo, ["rev-parse", `${record.headSha}^`])).stdout.trim();
  if (parent !== record.baseSha) {
    throw new SpecstarError(
      `spec PR ${record.head} is not based on ${record.target} (${record.baseSha})`,
      "spec_pr_base",
    );
  }
  await updateRef(repo, record.target, record.headSha);
  record.state = "merged";
  await writeJson(specPrPath(repo, record.featureId, record.n), record);
  const feature = await loadFeature(repo, record.featureId);
  run.revision = feature.revision;
  emitEvent(run, "spec-pr.merged", { ...record, revision: feature.revision }, emit);
  await saveRun(repo, run);
}

async function runAgent(
  repo: string,
  run: RunState,
  agent: AgentName,
  phase: PhaseName,
  emit?: Emit,
  port?: number,
): Promise<{ result: AgentResult; clone: CloneRecord }> {
  const config = await loadConfig(repo);
  const feature = await loadFeature(repo, run.featureId);
  const chosenPort = port ?? (await allocatePort());
  const selection = await selectSandbox();
  const dest = join(repo, ".specstar", "work", run.id, `${phase}-${agent}-r${run.round}`);
  const tree = await exportAgentTree(repo, await revParse(repo, config.baseBranch), dest);
  emitEvent(
    run,
    "sandbox.selected",
    { agent, phase, round: run.round, ...selection, port: chosenPort },
    emit,
  );
  const sandbox = await createSandbox({
    mode: selection.mode,
    port: chosenPort,
    cloneDir: dest,
    dockerAvailable: selection.dockerAvailable,
    fallbackReason: selection.fallbackReason,
    network: config.network,
    egressHosts: config.egressHosts,
    remote: remoteFor(config, run.runners[agent]),
  });
  const result = await runPreparedAgent(repo, run, feature, agent, phase, sandbox);
  if (result.sandboxPort && result.sandboxPort !== String(chosenPort)) {
    throw new SpecstarError(
      `sandbox port mismatch for ${agent}: injected ${chosenPort}, process saw ${result.sandboxPort}`,
      "sandbox_port",
    );
  }
  const clone = await rememberClone(run, {
    agent,
    phase,
    round: run.round,
    tree,
    head: tree.base,
    sandboxMode: selection.mode,
    sandboxPort: chosenPort,
    echoedPort: result.sandboxPort,
    fallbackReason: selection.fallbackReason,
  });
  await saveRun(repo, run);
  return { result, clone };
}

async function runPreparedAgent(
  repo: string,
  run: RunState,
  feature: FeatureDoc,
  agent: AgentName,
  phase: PhaseName,
  sandbox: Sandbox,
  suite?: SuiteResult,
): Promise<AgentResult> {
  const config = await loadConfig(repo);
  const prompt = await readFile(join(repo, config.agents[agent].prompt), "utf8");
  const request = {
    agent,
    phase,
    model: run.models[agent],
    runner: run.runners[agent],
    prompt,
    featureId: feature.id,
    featureMarkdown: feature.markdown,
    round: run.round,
    testOutput: suite?.output,
    rewrite: agent === "sanity" ? effectiveRewrite(config, feature) : undefined,
  };
  const taskDir = join(sandbox.cloneDir, ".specstar", "task");
  await mkdir(taskDir, { recursive: true });
  await writeFile(join(taskDir, "feature.md"), feature.markdown);
  await writeFile(join(taskDir, "prompt.md"), composePrompt(request, sandbox.port));
  const runner = createRunner(run.runners[agent]);
  return runner.run(request, sandbox);
}

async function rememberClone(
  run: RunState,
  input: {
    agent: string;
    phase: string;
    round: number;
    tree: AgentTree;
    head: string;
    sandboxMode: "docker" | "local";
    sandboxPort: number;
    echoedPort?: string;
    fallbackReason?: string;
  },
): Promise<CloneRecord> {
  const record: CloneRecord = {
    agent: input.agent,
    phase: input.phase,
    round: input.round,
    path: input.tree.path,
    cloneCommand: input.tree.command,
    base: input.tree.base,
    head: input.head,
    remotes: [],
    refs: [],
    sandboxMode: input.sandboxMode,
    sandboxPort: input.sandboxPort,
    echoedPort: input.echoedPort,
    fallbackReason: input.fallbackReason,
  };
  run.clones.push(record);
  return record;
}

async function selectSandbox(): Promise<{
  mode: "docker" | "local";
  dockerAvailable: boolean;
  fallbackReason?: string;
}> {
  const available = await dockerAvailable();
  if (unsafeLocalRequested()) {
    warnUnsafeLocal();
    return {
      mode: "local",
      dockerAvailable: available,
      fallbackReason: "unsafe-local: Docker sandbox bypassed",
    };
  }
  if (!available) throw new SpecstarError(DOCKER_REQUIRED, "docker_unavailable");
  return { mode: "docker", dockerAvailable: true };
}

async function mergeCommits(repo: string, ours: string, theirs: string, message: string): Promise<string | null> {
  const merged = await git(repo, ["merge-tree", "--write-tree", ours, theirs], { allowFail: true });
  if (merged.code !== 0) return null;
  const tree = merged.stdout.split("\n")[0]?.trim() ?? "";
  if (!/^[0-9a-f]{40}$/.test(tree)) return null;
  const commit = await git(repo, ["commit-tree", tree, "-p", ours, "-p", theirs, "-m", message]);
  return commit.stdout.trim();
}

function canAutoMerge(config: Config, run: RunState, risk: Risk): boolean {
  if (run.autoMerges >= config.maxAutoRounds) return false;
  return RISK_RANK[risk] <= RISK_RANK[config.autoMergeMaxRisk];
}

function remoteFor(config: Config, runner: string): { host: string; user: string; identity: string } | undefined {
  if (runner === "scripted") return undefined;
  if (config.remote.transport !== "ssh" || !config.remote.host) return undefined;
  return { host: config.remote.host, user: config.remote.user, identity: config.remote.identity };
}

async function withEffectiveAgents(config: Config): Promise<Config> {
  const next = structuredClone(config);
  let ollama: OllamaCheck | undefined;
  for (const name of AGENT_NAMES) {
    const agent = next.agents[name];
    if (agent.runner === "scripted") continue;
    const remote = next.remote.transport === "ssh" && next.remote.host;
    if (remote) continue;
    const found = await execCommandExists(agent.runner);
    if (!found) {
      agent.runner = "scripted";
      agent.model = "scripted-deterministic";
      continue;
    }
    const tag = ollamaTag(agent.model);
    if (tag) {
      ollama ??= await checkOllama(next.ollamaUrl, tag);
      const check = ollama.tag === tag ? ollama : await checkOllama(next.ollamaUrl, tag);
      if (check.state !== "ok") {
        warnOllamaFallback(check);
        agent.runner = "scripted";
        agent.model = "scripted-deterministic";
      }
    }
  }
  return next;
}

async function execCommandExists(command: string): Promise<boolean> {
  const { exec } = await import("./util.js");
  const result = await exec("sh", ["-c", `command -v ${command}`]);
  return result.code === 0;
}

function newRun(feature: FeatureDoc, config: Config, prompts: string): RunState {
  const models = {} as RunState["models"];
  const runners = {} as RunState["runners"];
  for (const name of AGENT_NAMES) {
    models[name] = config.agents[name].model;
    runners[name] = config.agents[name].runner;
  }
  return {
    id: `run_${feature.id}_r1_${shortId()}`,
    featureId: feature.id,
    slug: feature.slug,
    title: feature.title,
    featurePath: feature.path,
    round: 1,
    revision: feature.revision,
    stage: "need_sanity",
    status: "running",
    anchorMismatch: null,
    clones: [],
    specPrs: [],
    autoMerges: 0,
    models,
    runners,
    promptsCommit: prompts,
    testRuns: [],
    events: [],
    createdAt: nowIso(),
    updatedAt: nowIso(),
  };
}

async function failRun(
  repo: string,
  run: RunState,
  error: { code: string; message: string; paths?: string[] },
  emit?: Emit,
): Promise<false> {
  run.status = "failed";
  run.stage = "failed";
  run.error = error;
  emitEvent(run, "run.failed", error, emit);
  await saveRun(repo, run);
  return false;
}

function emitEvent(run: RunState, type: string, data: unknown, emit?: Emit): void {
  const event: RunEvent = { id: run.events.length + 1, type, ts: nowIso(), data };
  run.events.push(event);
  emit?.(type, { runId: run.id, ...asRecord(data), id: event.id });
}

function asRecord(data: unknown): Record<string, unknown> {
  if (!data || typeof data !== "object") return { value: data };
  return data as Record<string, unknown>;
}

function errorShape(error: unknown): { code: string; message: string; paths?: string[] } {
  if (error instanceof SpecstarError) {
    const paths = Array.isArray((error.details as { paths?: string[] } | undefined)?.paths)
      ? (error.details as { paths: string[] }).paths
      : undefined;
    return { code: error.code, message: error.message, paths };
  }
  return { code: "failed", message: error instanceof Error ? error.message : String(error) };
}

const saveQueues = new Map<string, Promise<void>>();

async function saveRun(repo: string, run: RunState): Promise<void> {
  const key = `${repo}\0${run.id}`;
  const previous = saveQueues.get(key) ?? Promise.resolve();
  const job = previous.then(async () => {
    run.updatedAt = nowIso();
    await writeJson(join(repo, ".specstar", "runs", `${run.id}.json`), run);
  });
  saveQueues.set(
    key,
    job.then(
      () => undefined,
      () => undefined,
    ),
  );
  return job;
}

async function readRun(repo: string, runId: string): Promise<RunState> {
  try {
    const raw = await readFile(join(repo, ".specstar", "runs", `${runId}.json`), "utf8");
    return JSON.parse(raw) as RunState;
  } catch {
    throw new SpecstarError(`unknown run '${runId}'`, "unknown_run");
  }
}

async function resolveRun(repo: string, runId: string | undefined): Promise<RunState> {
  if (runId) return readRun(repo, runId);
  const runs = await listRuns(repo);
  const waiting = runs.filter((run) => run.status === "waiting");
  if (waiting.length === 1) return waiting[0];
  if (waiting.length === 0) throw new SpecstarError("no run is waiting for approval", "not_waiting");
  throw new SpecstarError("more than one run is waiting; pass a run id", "run_ambiguous");
}

function specPrPath(repo: string, featureId: string, n: number): string {
  return join(repo, ".specstar", "spec-prs", `${featureId}-${n}.json`);
}

async function allocatePort(): Promise<number> {
  const { freePort } = await import("./util.js");
  return freePort();
}

async function ensureGitignore(repo: string): Promise<void> {
  const marker = ".specstar/work/";
  const needed = [".specstar/work/", ".specstar/runs/", ".specstar/spec-prs/", ".specstar/lock", ""];
  const path = join(repo, ".gitignore");
  let current = "";
  try {
    current = await readFile(path, "utf8");
  } catch {
    current = "";
  }
  if (current.includes(marker)) return;
  const next = `${current.trimEnd()}\n\n# specstar\n${needed.join("\n")}`.replace(/^\n+/, "");
  await writeFile(path, next.endsWith("\n") ? next : `${next}\n`);
}

async function withLock<T>(repo: string, fn: () => Promise<T>): Promise<T> {
  const lockPath = join(repo, ".specstar", "lock");
  await mkdir(join(repo, ".specstar"), { recursive: true });
  const started = Date.now();
  while (true) {
    try {
      const handle = await (await import("node:fs/promises")).open(lockPath, "wx");
      await handle.writeFile(String(process.pid));
      await handle.close();
      break;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EEXIST") throw error;
      const owner = Number(await readFile(lockPath, "utf8").catch(() => "0"));
      if (!pidAlive(owner) || Date.now() - started > 15000) {
        await rm(lockPath, { force: true });
        continue;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  try {
    return await fn();
  } finally {
    await rm(lockPath, { force: true });
  }
}

function pidAlive(pid: number): boolean {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function featureRefFor(id: string): string {
  return featureRef(id);
}

let ollamaWarned = false;
export function warnOllamaFallback(check: OllamaCheck): void {
  if (ollamaWarned) return;
  ollamaWarned = true;
  process.stderr.write(
    `\n!! specstar: ${check.message}.\n!! Falling back to the scripted runner (no real model). Fix: ${check.fix}\n\n`,
  );
}
