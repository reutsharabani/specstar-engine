import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { showFile } from "./git.js";
import { SpecstarError } from "./util.js";

export const DEFAULT_IMPLEMENTOR_FORBIDDEN = ["tests", "features", ".specstar"];
export const DEFAULT_TESTER_ROOT = "tests";

export interface OwnershipViolation {
  path: string;
  reason: string;
}

export function checkImplementorPaths(paths: string[], forbidden: string[] = DEFAULT_IMPLEMENTOR_FORBIDDEN): OwnershipViolation[] {
  const violations: OwnershipViolation[] = [];
  for (const file of paths) {
    const top = topSegment(file);
    if (forbidden.includes(top)) {
      violations.push({
        path: file,
        reason: `implementor may only modify the application tree, never ${top}/`,
      });
    }
  }
  return violations;
}

export function checkTesterPaths(paths: string[], testerRoot = DEFAULT_TESTER_ROOT): OwnershipViolation[] {
  const violations: OwnershipViolation[] = [];
  for (const file of paths) {
    if (topSegment(file) !== testerRoot) {
      violations.push({
        path: file,
        reason: "tester may only modify tests/",
      });
    }
  }
  return violations;
}

export async function checkSupersedes(input: {
  repo: string;
  baseSha: string;
  headSha: string;
  statuses: string[];
  featureId: string;
  supersedes: string[];
  /** When set, head contents are read from this git-less tree instead of headSha. */
  headRoot?: string;
}): Promise<OwnershipViolation[]> {
  const violations: OwnershipViolation[] = [];
  const changed = changedPaths(input.statuses).filter((file) => topSegment(file) === "tests");
  for (const file of changed) {
    if (file === "tests/manifest.json") continue;
    const next = await readHead(input, file);
    const prev = await showFile(input.repo, input.baseSha, file);
    const owner =
      annotation(next) ?? annotation(prev) ?? ownerFromPath(file);
    if (!owner) {
      violations.push({
        path: file,
        reason: "tester files must declare `@feature: NNNN` so ownership is explicit",
      });
      continue;
    }
    if (owner !== input.featureId && !input.supersedes.includes(owner)) {
      violations.push({
        path: file,
        reason: `${file} belongs to feature ${owner}, which this feature does not supersede`,
      });
    }
  }

  const baseManifest = parseManifest(await showFile(input.repo, input.baseSha, "tests/manifest.json"));
  const headManifest = parseManifest(await readHead(input, "tests/manifest.json"));
  if (changed.includes("tests/manifest.json") || baseManifest.cases.length > 0) {
    for (const prior of baseManifest.cases) {
      const current = headManifest.cases.find((item) => item.id === prior.id);
      const owned = prior.feature === input.featureId || input.supersedes.includes(prior.feature);
      if (!current) {
        if (!owned) {
          violations.push({
            path: "tests/manifest.json",
            reason: `manifest dropped case ${prior.id} owned by feature ${prior.feature}, which is not superseded`,
          });
        }
        continue;
      }
      if (current.feature !== prior.feature || current.run !== prior.run) {
        if (!owned) {
          violations.push({
            path: "tests/manifest.json",
            reason: `manifest changed case ${prior.id} owned by feature ${prior.feature}, which is not superseded`,
          });
        }
      }
    }
    for (const created of headManifest.cases) {
      const prior = baseManifest.cases.find((item) => item.id === created.id);
      if (!prior && created.feature !== input.featureId) {
        violations.push({
          path: "tests/manifest.json",
          reason: `new manifest case ${created.id} must belong to feature ${input.featureId}`,
        });
      }
    }
  }
  return violations;
}

export function ownershipError(agent: string, violations: OwnershipViolation[]): SpecstarError {
  const lines = violations.map((item) => `- ${item.path}: ${item.reason}`);
  return new SpecstarError(
    `ownership rejected for ${agent}. The commit was not fetched into the repository.\n${lines.join("\n")}`,
    "ownership_rejected",
    { paths: violations.map((item) => item.path), violations },
  );
}

export function pathsFromNameStatus(statuses: string[]): string[] {
  const paths: string[] = [];
  for (const line of statuses) {
    const parts = line.split("\t");
    if (parts[0]?.startsWith("R") || parts[0]?.startsWith("C")) {
      if (parts[1]) paths.push(parts[1]);
      if (parts[2]) paths.push(parts[2]);
      continue;
    }
    if (parts[1]) paths.push(parts[1]);
  }
  return paths;
}

async function readHead(
  input: { repo: string; headSha: string; headRoot?: string },
  file: string,
): Promise<string | null> {
  if (input.headRoot) {
    try {
      return await readFile(join(input.headRoot, file), "utf8");
    } catch {
      return null;
    }
  }
  return showFile(input.repo, input.headSha, file);
}

function changedPaths(statuses: string[]): string[] {
  return pathsFromNameStatus(statuses);
}

function topSegment(file: string): string {
  return file.replace(/\\/g, "/").split("/")[0] ?? "";
}

function annotation(content: string | null): string | null {
  if (!content) return null;
  const match = content.match(/@feature:\s*(\d{4})/);
  return match ? match[1] : null;
}

function ownerFromPath(file: string): string | null {
  const base = file.split("/").pop() ?? "";
  const match = /^(\d{4})-/.exec(base);
  return match ? match[1] : null;
}

interface ManifestCase {
  id: string;
  feature: string;
  run: string;
}

function parseManifest(raw: string | null): { cases: ManifestCase[] } {
  if (!raw) return { cases: [] };
  try {
    const parsed = JSON.parse(raw) as { cases?: ManifestCase[] };
    const cases = Array.isArray(parsed.cases) ? parsed.cases : [];
    return {
      cases: cases.map((item) => ({
        id: String(item.id ?? ""),
        feature: String(item.feature ?? ""),
        run: String(item.run ?? ""),
      })),
    };
  } catch {
    return { cases: [] };
  }
}
