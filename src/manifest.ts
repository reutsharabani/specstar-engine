import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { exec } from "./util.js";

export interface CaseResult {
  id: string;
  feature: string;
  run: string;
  anchors: string[];
  code: number;
  ok: boolean;
  output: string;
}

export interface SuiteResult {
  ok: boolean;
  output: string;
  cases: CaseResult[];
  manifestPath: string;
}

export async function runBlackboxSuite(repo: string, timeoutMs: number): Promise<SuiteResult> {
  const manifestPath = join(repo, "tests", "manifest.json");
  let raw: string;
  try {
    raw = await readFile(manifestPath, "utf8");
  } catch {
    return {
      ok: false,
      output: "tests/manifest.json is missing. The tester must commit a self-contained blackbox manifest.",
      cases: [],
      manifestPath,
    };
  }
  let parsed: { runtime?: string; cases?: Array<{ id?: string; feature?: string; run?: string; anchors?: unknown }> };
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    return {
      ok: false,
      output: `tests/manifest.json is not valid JSON: ${(error as Error).message}`,
      cases: [],
      manifestPath,
    };
  }
  const cases = parsed.cases ?? [];
  if (cases.length === 0) {
    return {
      ok: false,
      output: "tests/manifest.json has no cases. Historical and new blackbox cases must be listed.",
      cases: [],
      manifestPath,
    };
  }
  const results: CaseResult[] = [];
  const chunks: string[] = [`runtime: ${parsed.runtime ?? "unspecified"}`];
  let ok = true;
  for (const item of cases) {
    const run = String(item.run ?? "");
    const id = String(item.id ?? run);
    const feature = String(item.feature ?? "");
    const anchors = Array.isArray(item.anchors) ? item.anchors.map(String) : [];
    if (!run) {
      ok = false;
      results.push({ id, feature, run, anchors, code: 1, ok: false, output: "case has an empty run command" });
      chunks.push(`FAIL ${id}: empty run command`);
      continue;
    }
    const result = await exec("sh", ["-c", run], { cwd: repo, timeoutMs });
    const output = `${result.stdout}${result.stderr}`.trim();
    const caseOk = result.code === 0;
    if (!caseOk) ok = false;
    results.push({ id, feature, run, anchors, code: result.code, ok: caseOk, output });
    chunks.push(`${caseOk ? "PASS" : "FAIL"} ${id} (feature ${feature}) exit ${result.code}`);
    if (output) chunks.push(output);
  }
  return { ok, output: chunks.join("\n"), cases: results, manifestPath };
}
