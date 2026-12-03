import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { AGENT_NAMES, loadConfig, type AgentName, type Config } from "./config.js";
import { checkFeatureContract, parseFrontmatter, serializeFeature, type ContractCheck } from "./frontmatter.js";
import { featureRef, loadFeature } from "./feature.js";
import { git, headSha, listRefs, promptsCommit } from "./git.js";
import { listRuns, type RunState, type SpecPrRecord } from "./pipeline.js";
import { pipelineSteps, type Step } from "./steps.js";
import { describeSandbox, dockerAvailable, unsafeLocalRequested } from "./sandbox.js";

export interface Trailers {
  feature?: string;
  featureRevision?: string;
  promptsCommit?: string;
  specstarRun?: string;
  implementorModel?: string;
  testerModel?: string;
  verifierResult?: string;
  specRewrite?: string;
}

export interface ProvenanceCommit {
  sha: string;
  short: string;
  subject: string;
  trailers: Trailers;
}

export interface FeatureView {
  id: string;
  slug: string;
  title: string;
  path: string;
  revision: number;
  supersedes: string[];
  rewrite?: "modify" | "off";
  status: "landed" | "on-main" | "in-progress" | "waiting" | "failed";
  markdown: string;
  ref: string;
  landed: ProvenanceCommit | null;
  runId?: string;
  runStatus?: string;
  runStage?: string;
}

export interface PromptCommit {
  sha: string;
  short: string;
  date: string;
  subject: string;
  features: string[];
}

export interface StudioSnapshot {
  head: string | null;
  headShort: string | null;
  branch: string;
  promptsCommit: string | null;
  promptsShort: string | null;
  config: {
    port: number;
    sandbox: Config["sandbox"];
    autoApprovePlans: boolean;
    specRewrite: Config["specRewrite"];
    autoMergeMaxRisk: Config["autoMergeMaxRisk"];
    maxAutoRounds: number;
    agents: Config["agents"];
  };
  sandbox: {
    requested: Config["sandbox"];
    effective: "docker" | "local";
    dockerAvailable: boolean;
    fallbackReason?: string;
    dockerfile: string;
    commands: { scripted: string[]; claude: string[]; codex: string[]; opencode: string[] };
    blindness: string[];
    boundaries: Array<{ path: string; owner: string; rule: string }>;
  };
  features: FeatureView[];
  runs: Array<RunState & { steps: Step[] }>;
  specPrs: SpecPrRecord[];
  commits: ProvenanceCommit[];
  promptHistory: Record<AgentName, PromptCommit[]>;
}

export async function loadStudio(repo: string): Promise<StudioSnapshot> {
  const config = await loadConfig(repo);
  const [head, branchResult, prompts, runs, described, dockerUp, commits] = await Promise.all([
    headSha(repo),
    git(repo, ["rev-parse", "--abbrev-ref", "HEAD"], { allowFail: true }),
    promptsCommit(repo),
    listRuns(repo),
    describeSandbox(),
    dockerAvailable(),
    readProvenance(repo),
  ]);
  const features = await readFeatures(repo, commits, runs);
  const specPrs = await readSpecPrs(repo, runs);
  const unsafe = unsafeLocalRequested();
  const effective: "docker" | "local" = dockerUp && !unsafe ? "docker" : "local";
  const promptHistory = await readPromptHistory(repo, commits);
  return {
    head,
    headShort: head ? head.slice(0, 7) : null,
    branch: branchResult.stdout.trim() || "main",
    promptsCommit: prompts,
    promptsShort: prompts ? prompts.slice(0, 7) : null,
    config: {
      port: config.port,
      sandbox: config.sandbox,
      autoApprovePlans: config.autoApprovePlans,
      specRewrite: config.specRewrite,
      autoMergeMaxRisk: config.autoMergeMaxRisk,
      maxAutoRounds: config.maxAutoRounds,
      agents: config.agents,
    },
    sandbox: {
      requested: config.sandbox,
      effective,
      dockerAvailable: dockerUp,
      fallbackReason: unsafe
        ? "unsafe-local: agents run outside Docker."
        : dockerUp
          ? undefined
          : "Docker is required. Pass --unsafe-local to run on this machine.",
      dockerfile: described.dockerfile,
      commands: described.commands,
      blindness: [
        "git archive of one commit",
        "agent tree has no .git",
        "Specstar commits after the ownership diff",
      ],
      boundaries: [
        { path: "app tree", owner: "Implementor", rule: "Everything except tests/, features/, and .specstar/" },
        { path: "tests/", owner: "Tester", rule: "Self-contained blackbox suite and manifest only" },
        { path: "features/", owner: "Feature stream", rule: "Neither blind agent may edit it" },
        { path: ".specstar/", owner: "Harness", rule: "Prompts, config, and run state stay outside both agents" },
      ],
    },
    features,
    runs: runs.map((run) => ({ ...run, steps: pipelineSteps(run) })),
    specPrs,
    commits,
    promptHistory,
  };
}

export function previewFeature(input: {
  title?: string;
  slug?: string;
  criteria?: string[];
  contract?: string[];
  anchors?: string[];
  supersedes?: string[];
  body?: string;
}): { markdown: string } & ContractCheck {
  const title = (input.title ?? "").trim() || "Untitled feature";
  const slug = (input.slug ?? "").trim() || "draft";
  const criteria = (input.criteria ?? []).map((line) => line.trim()).filter(Boolean);
  const contract = (input.contract ?? []).map((line) => line.trim()).filter(Boolean);
  const anchors = (input.anchors ?? []).map((line) => line.trim()).filter(Boolean);
  const supersedes = (input.supersedes ?? []).map((line) => line.trim()).filter(Boolean);
  const body =
    input.body?.trim() ||
    [
      `# ${title}`,
      "",
      "## Success criteria",
      "",
      ...(criteria.length ? criteria.map((line) => `- ${line}`) : ["- "]),
      "",
      "## Observable runtime contract",
      "",
      ...(contract.length ? contract.map((line) => `- ${line}`) : ["- "]),
      "",
      "## Anchors",
      "",
      ...(anchors.length ? anchors.map((line) => `- ${line}`) : ["- observable-anchor"]),
      "",
    ].join("\n");
  const markdown = serializeFeature(
    { id: "0000", slug, title, supersedes, revision: 1 },
    body.replace(/^\uFEFF/, "").replace(/^---[\s\S]*?\n---\n?/, ""),
  );
  return { markdown, ...checkFeatureContract(markdown) };
}

export async function unifiedDiff(repo: string, sha: string): Promise<string> {
  const parent = await git(repo, ["rev-parse", "--verify", `${sha}^1`], { allowFail: true });
  if (parent.code !== 0) {
    const show = await git(repo, ["show", "--format=", "--unified=3", sha], { allowFail: true });
    return clip(show.stdout);
  }
  const diff = await git(repo, ["diff", "--unified=3", `${sha}^1`, sha], { allowFail: true });
  return clip(diff.stdout || "(no textual diff)");
}

export async function specPrDiff(repo: string, headSha: string): Promise<string> {
  return unifiedDiff(repo, headSha);
}

async function readFeatures(repo: string, commits: ProvenanceCommit[], runs: RunState[]): Promise<FeatureView[]> {
  const byId = new Map<string, FeatureView>();
  const landedByFeature = new Map<string, ProvenanceCommit>();
  for (const commit of commits) {
    if (commit.trailers.feature && commit.trailers.verifierResult && !landedByFeature.has(commit.trailers.feature)) {
      landedByFeature.set(commit.trailers.feature, commit);
    }
  }
  let names: string[] = [];
  try {
    names = (await readdir(join(repo, "features"))).filter((name) => /^\d{4}-.+\.md$/.test(name));
  } catch {
    names = [];
  }
  for (const name of names) {
    const id = name.slice(0, 4);
    const markdown = await readFile(join(repo, "features", name), "utf8");
    byId.set(id, featureFromMarkdown(id, `features/${name}`, markdown, landedByFeature.get(id) ?? null, runs));
  }
  const refs = await listRefs(repo, "refs/specstar/feat");
  for (const ref of refs) {
    const id = ref.ref.split("/").pop() ?? "";
    if (!/^\d{4}$/.test(id) || byId.has(id)) continue;
    try {
      const doc = await loadFeature(repo, id);
      const view = featureFromMarkdown(id, doc.path, doc.markdown, landedByFeature.get(id) ?? null, runs);
      if (view.status === "on-main") view.status = view.landed ? "landed" : "in-progress";
      byId.set(id, view);
    } catch {
      // dangling ref
    }
  }
  return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
}

function featureFromMarkdown(
  id: string,
  path: string,
  markdown: string,
  landed: ProvenanceCommit | null,
  runs: RunState[],
): FeatureView {
  const parsed = parseFrontmatter(markdown);
  const supersedes = Array.isArray(parsed.fields.supersedes) ? parsed.fields.supersedes.map(String) : [];
  const revisionValue = parsed.fields.revision;
  const revision = typeof revisionValue === "number" ? revisionValue : Number(revisionValue ?? 1);
  const slug = String(parsed.fields.slug ?? path.replace(/^features\/\d{4}-/, "").replace(/\.md$/, ""));
  const title = String(parsed.fields.title ?? slug);
  const run = runs.find((item) => item.featureId === id);
  let status: FeatureView["status"] = landed ? "landed" : "on-main";
  if (run?.status === "waiting") status = "waiting";
  else if (run?.status === "failed" && !landed) status = "failed";
  else if (run?.status === "running") status = "waiting";
  if (run?.rejection && !landed && (run.stage === "need_spec_merge" || run.stage === "failed")) status = "failed";
  return {
    id,
    slug,
    title,
    path,
    revision: Number.isFinite(revision) ? revision : 1,
    supersedes,
    rewrite: parsed.fields.rewrite === "off" || parsed.fields.rewrite === "modify" ? parsed.fields.rewrite : undefined,
    status,
    markdown,
    ref: featureRef(id),
    landed,
    runId: run?.id,
    runStatus: run?.status,
    runStage: run?.stage,
  };
}

async function readProvenance(repo: string): Promise<ProvenanceCommit[]> {
  const result = await git(repo, ["log", "-n", "300", "--format=%H%x1f%s%x1f%b%x1e"], { allowFail: true });
  if (result.code !== 0 || !result.stdout.trim()) return [];
  const commits: ProvenanceCommit[] = [];
  for (const record of result.stdout.split("\x1e")) {
    if (!record.trim()) continue;
    const [rawSha, subject, body] = record.split("\x1f");
    const sha = (rawSha ?? "").trim();
    if (!/^[0-9a-f]{7,}$/i.test(sha)) continue;
    const trailers = parseTrailers(`${subject ?? ""}\n${body ?? ""}`);
    if (!trailers.feature && !trailers.verifierResult && !trailers.promptsCommit) continue;
    commits.push({
      sha,
      short: sha.slice(0, 7),
      subject: (subject ?? "").trim(),
      trailers,
    });
  }
  return commits;
}

export function parseTrailers(message: string): Trailers {
  const grab = (name: string) => {
    const match = message.match(new RegExp(`^${name}:\\s*(.+)$`, "m"));
    return match?.[1].trim();
  };
  return {
    feature: grab("Feature"),
    featureRevision: grab("Feature-Revision"),
    promptsCommit: grab("Prompts-Commit"),
    specstarRun: grab("Specstar-Run"),
    implementorModel: grab("Implementor-Model"),
    testerModel: grab("Tester-Model"),
    verifierResult: grab("Verifier-Result"),
    specRewrite: grab("Spec-Rewrite"),
  };
}

async function readSpecPrs(repo: string, runs: RunState[]): Promise<SpecPrRecord[]> {
  const map = new Map<string, SpecPrRecord>();
  for (const run of runs) {
    for (const pr of run.specPrs) map.set(`${pr.featureId}/${pr.n}`, pr);
  }
  try {
    const names = (await readdir(join(repo, ".specstar", "spec-prs"))).filter((name) => name.endsWith(".json"));
    for (const name of names) {
      const record = JSON.parse(await readFile(join(repo, ".specstar", "spec-prs", name), "utf8")) as SpecPrRecord;
      map.set(`${record.featureId}/${record.n}`, record);
    }
  } catch {
    // no spec pr directory
  }
  const refs = await listRefs(repo, "refs/specstar/suggest");
  for (const ref of refs) {
    const match = /refs\/specstar\/suggest\/(\d{4})\/(\d+)$/.exec(ref.ref);
    if (!match) continue;
    const key = `${match[1]}/${match[2]}`;
    if (map.has(key)) continue;
    const message = await git(repo, ["log", "-1", "--format=%B", ref.sha], { allowFail: true });
    const riskMatch = message.stdout.match(/^Risk:\s*(low|medium|high)/m);
    map.set(key, {
      featureId: match[1],
      n: Number(match[2]),
      risk: (riskMatch?.[1] as SpecPrRecord["risk"]) ?? "medium",
      target: featureRef(match[1]),
      head: ref.ref,
      baseSha: "",
      headSha: ref.sha,
      state: "open",
      summary: message.stdout.split("\n")[0] ?? "",
      round: 1,
    });
  }
  return [...map.values()].sort((a, b) => a.featureId.localeCompare(b.featureId) || a.n - b.n);
}

async function readPromptHistory(repo: string, commits: ProvenanceCommit[]): Promise<Record<AgentName, PromptCommit[]>> {
  const history = {} as Record<AgentName, PromptCommit[]>;
  for (const name of AGENT_NAMES) {
    const result = await git(
      repo,
      ["log", "-n", "20", "--format=%H%x1f%aI%x1f%s", "--", `.specstar/prompts/${name}.md`],
      { allowFail: true },
    );
    const entries: PromptCommit[] = [];
    if (result.code === 0 && result.stdout.trim()) {
      for (const line of result.stdout.trim().split("\n")) {
        const [sha, date, subject] = line.split("\x1f");
        if (!sha) continue;
        const features = commits
          .filter((commit) => commit.trailers.promptsCommit === sha && commit.trailers.feature)
          .map((commit) => commit.trailers.feature as string);
        entries.push({
          sha,
          short: sha.slice(0, 7),
          date: date ?? "",
          subject: subject ?? "",
          features: [...new Set(features)],
        });
      }
    }
    history[name] = entries;
  }
  return history;
}

function clip(text: string): string {
  if (text.length <= 80_000) return text;
  return `${text.slice(0, 80_000)}\n… diff truncated …\n`;
}

export interface RewriteView {
  rewritten: boolean;
  raw: string;
  current: string;
  diff: string;
}

/** Raw text the author wrote vs the spec the agents use. Reference only; agents never see the raw side. */
export async function rewriteView(repo: string, id: string): Promise<RewriteView> {
  const ref = `refs/specstar/raw/${id}`;
  const sha = (await git(repo, ["rev-parse", "--verify", ref], { allowFail: true })).stdout.trim();
  const doc = await loadFeature(repo, id);
  if (!sha) return { rewritten: false, raw: doc.markdown, current: doc.markdown, diff: "" };
  const rawPath = `features/raw/${id}-${doc.slug}.raw.md`;
  const raw = (await git(repo, ["show", `${ref}:${rawPath}`], { allowFail: true })).stdout;
  const diff = await git(repo, ["diff", "--no-color", "--unified=2", `${ref}:${rawPath}`, `${doc.ref}:${doc.path}`], { allowFail: true });
  return { rewritten: true, raw, current: doc.markdown, diff: clip(diff.stdout.split("\n").slice(4).join("\n")) };
}
