import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { loadConfig } from "./config.js";
import { featureAnchors, normalizeAnchor } from "./feature.js";
import { git } from "./git.js";
import { runBlackboxSuite } from "./manifest.js";
import { listRuns } from "./pipeline.js";
import { loadStudio, type FeatureView, type StudioSnapshot } from "./studio.js";
import { nowIso } from "./util.js";

export type AnchorStatus = "pass" | "fail" | "untested" | "unrun";

export interface CoveringCase {
  id: string;
  ok: boolean | null;
  via: "declared" | "name";
  line?: string;
}

export interface AnchorRow {
  anchor: string;
  status: AnchorStatus;
  cases: CoveringCase[];
  supersededBy: string[];
}

export interface FeatureBehaviours {
  id: string;
  title: string;
  status: FeatureView["status"];
  anchors: AnchorRow[];
  pass: number;
  fail: number;
  unrun: number;
  untested: number;
  /** Anchors with at least one covering case, over all anchors. */
  coverage: number;
  supersedes: string[];
  supersededBy: string[];
}

export interface BehavioursReport {
  features: FeatureBehaviours[];
  totals: { anchors: number; pass: number; fail: number; unrun: number; untested: number; coverage: number };
  /** Where the pass/fail data came from. Empty means nothing has run yet. */
  sources: Array<{ kind: "run" | "suite"; at: string; label: string }>;
}

interface CaseInfo {
  id: string;
  feature: string;
  anchors: string[];
}
interface Result {
  ok: boolean;
  line: string;
}

const SUITE_FILE = ["", ".specstar", "suite-last.json"];

/** Run the whole blackbox suite on the current checkout and remember the result. */
export async function runSuiteNow(repo: string): Promise<{ ok: boolean; cases: number; failed: number }> {
  const config = await loadConfig(repo);
  const suite = await runBlackboxSuite(repo, config.testTimeoutMs);
  const payload = {
    at: nowIso(),
    ok: suite.ok,
    cases: suite.cases.map((item) => ({ id: item.id, feature: item.feature, anchors: item.anchors, ok: item.ok, line: item.ok ? "" : item.output.split("\n").filter(Boolean).pop() ?? "" })),
  };
  await mkdir(join(repo, ".specstar"), { recursive: true });
  await writeFile(join(repo, ...SUITE_FILE.slice(1)), JSON.stringify(payload));
  return { ok: suite.ok, cases: payload.cases.length, failed: payload.cases.filter((item) => !item.ok).length };
}

export async function loadBehaviours(repo: string, snapshot?: StudioSnapshot): Promise<BehavioursReport> {
  const studio = snapshot ?? (await loadStudio(repo));
  const runs = await listRuns(repo);
  const known = new Map<string, CaseInfo>();
  const results = new Map<string, Result>();
  const sources: BehavioursReport["sources"] = [];

  const manifest = await git(repo, ["show", "HEAD:tests/manifest.json"], { allowFail: true });
  if (manifest.code === 0) {
    try {
      const parsed = JSON.parse(manifest.stdout) as { cases?: Array<{ id?: string; feature?: string; anchors?: unknown }> };
      for (const item of parsed.cases ?? []) {
        const id = String(item.id ?? "");
        if (id) known.set(id, { id, feature: String(item.feature ?? ""), anchors: asList(item.anchors) });
      }
    } catch {
      // unreadable manifest: no declared cases
    }
  }

  type Batch = { at: string; kind: "run" | "suite"; label: string; cases: Array<{ id: string; feature: string; anchors: string[]; ok: boolean; line: string }> };
  const batches: Batch[] = [];
  for (const run of runs) {
    const last = [...run.testRuns].reverse().find((item) => item.cases?.length);
    if (last?.cases) batches.push({ at: run.updatedAt, kind: "run", label: `${run.featureId} r${last.round}`, cases: last.cases });
  }
  try {
    const raw = JSON.parse(await readFile(join(repo, ...SUITE_FILE.slice(1)), "utf8")) as { at: string; cases: Batch["cases"] };
    batches.push({ at: raw.at, kind: "suite", label: "suite", cases: raw.cases });
  } catch {
    // no suite run yet
  }
  batches.sort((a, b) => (a.at < b.at ? -1 : 1));
  for (const batch of batches) {
    sources.push({ kind: batch.kind, at: batch.at, label: batch.label });
    for (const item of batch.cases) {
      results.set(item.id, { ok: item.ok, line: item.line });
      known.set(item.id, { id: item.id, feature: item.feature, anchors: item.anchors ?? [] });
    }
  }

  const supersededBy = new Map<string, string[]>();
  for (const feature of studio.features) {
    for (const old of feature.supersedes) supersededBy.set(old, [...(supersededBy.get(old) ?? []), feature.id]);
  }
  const anchorsOf = new Map(studio.features.map((feature) => [feature.id, featureAnchors(feature.markdown)]));

  const features: FeatureBehaviours[] = studio.features.map((feature) => {
    const anchors = anchorsOf.get(feature.id) ?? [];
    const rows: AnchorRow[] = anchors.map((anchor) => {
      const cases: CoveringCase[] = [];
      for (const info of known.values()) {
        const declared = info.anchors.map(normalizeAnchor).includes(anchor);
        const named = !declared && anchor.length >= 4 && normalizeAnchor(info.id).includes(anchor);
        if (!declared && !named) continue;
        const result = results.get(info.id);
        cases.push({ id: info.id, ok: result ? result.ok : null, via: declared ? "declared" : "name", line: result && !result.ok ? result.line : undefined });
      }
      let status: AnchorStatus = "untested";
      if (cases.length) {
        if (cases.some((item) => item.ok === false)) status = "fail";
        else if (cases.every((item) => item.ok === true)) status = "pass";
        else status = "unrun";
      }
      const later = (supersededBy.get(feature.id) ?? []).filter((id) => (anchorsOf.get(id) ?? []).includes(anchor));
      return { anchor, status, cases, supersededBy: later };
    });
    const count = (status: AnchorStatus) => rows.filter((row) => row.status === status).length;
    return {
      id: feature.id,
      title: feature.title,
      status: feature.status,
      anchors: rows,
      pass: count("pass"),
      fail: count("fail"),
      unrun: count("unrun"),
      untested: count("untested"),
      coverage: rows.length ? (rows.length - count("untested")) / rows.length : 0,
      supersedes: feature.supersedes,
      supersededBy: supersededBy.get(feature.id) ?? [],
    };
  });
  const sum = (key: "pass" | "fail" | "unrun" | "untested") => features.reduce((total, item) => total + item[key], 0);
  const anchors = features.reduce((total, item) => total + item.anchors.length, 0);
  return {
    features,
    totals: {
      anchors,
      pass: sum("pass"),
      fail: sum("fail"),
      unrun: sum("unrun"),
      untested: sum("untested"),
      coverage: anchors ? (anchors - sum("untested")) / anchors : 0,
    },
    sources,
  };
}

function asList(value: unknown): string[] {
  return Array.isArray(value) ? value.map(String) : [];
}
