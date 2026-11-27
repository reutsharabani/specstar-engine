import { randomBytes } from "node:crypto";
import { mkdir, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git } from "./git.js";
import { exec } from "./util.js";

export interface AgentTree {
  path: string;
  command: string[];
  base: string;
}

export interface TreeChange {
  status: "A" | "M" | "D";
  path: string;
}

const TASK_PREFIX = ".specstar/task";

/**
 * Export one commit as a plain directory. The agent workspace has no `.git`.
 */
export async function exportAgentTree(repo: string, sha: string, dest: string): Promise<AgentTree> {
  await rm(dest, { recursive: true, force: true });
  await mkdir(dest, { recursive: true });
  const tarPath = join(tmpdir(), `specstar-archive-${randomBytes(6).toString("hex")}.tar`);
  try {
    await git(repo, ["archive", "--format=tar", "-o", tarPath, sha]);
    const extracted = await exec("tar", ["-xf", tarPath, "-C", dest]);
    if (extracted.code !== 0) {
      throw new Error(`tar extract failed: ${extracted.stderr || extracted.stdout}`);
    }
  } finally {
    await rm(tarPath, { force: true });
  }
  await rm(join(dest, ".git"), { recursive: true, force: true });
  return {
    path: dest,
    command: ["git", "archive", "--format=tar", sha],
    base: sha,
  };
}

export async function diffAgainstCommit(repo: string, baseSha: string, workDir: string): Promise<TreeChange[]> {
  const listed = await git(repo, ["ls-tree", "-r", baseSha]);
  const base = new Map<string, string>();
  for (const line of listed.stdout.split("\n")) {
    if (!line) continue;
    const tab = line.indexOf("\t");
    if (tab < 0) continue;
    const meta = line.slice(0, tab).split(" ");
    const type = meta[1];
    const sha = meta[2];
    const path = line.slice(tab + 1);
    if (type !== "blob" || !sha || ignored(path)) continue;
    base.set(path, sha);
  }
  const present = await walkFiles(workDir);
  const changes: TreeChange[] = [];
  const seen = new Set<string>();
  for (const path of present) {
    seen.add(path);
    const hashed = await exec("git", ["hash-object", join(workDir, path)]);
    if (hashed.code !== 0) {
      throw new Error(`hash-object failed for ${path}: ${hashed.stderr}`);
    }
    const next = hashed.stdout.trim();
    const prev = base.get(path);
    if (!prev) changes.push({ status: "A", path });
    else if (prev !== next) changes.push({ status: "M", path });
  }
  for (const path of base.keys()) {
    if (!seen.has(path)) changes.push({ status: "D", path });
  }
  return changes;
}

/**
 * Build a commit in `repo` from the agent directory. The directory itself stays git-less.
 * Call this only after ownership has accepted the diff.
 */
export async function commitWorktree(repo: string, baseSha: string, workDir: string, message: string): Promise<string> {
  const index = join(tmpdir(), `specstar-index-${randomBytes(6).toString("hex")}`);
  const gitDir = join(repo, ".git");
  const env = { GIT_INDEX_FILE: index };
  const run = (args: string[]) => git(workDir, ["--git-dir", gitDir, ...args], { env });
  try {
    await run(["read-tree", baseSha]);
    const changes = await diffAgainstCommit(repo, baseSha, workDir);
    for (const change of changes) {
      if (change.status === "D") {
        await run(["update-index", "--remove", "--", change.path]);
        continue;
      }
      const abs = join(workDir, change.path);
      const hashed = await run(["hash-object", "-w", abs]);
      const mode = (await stat(abs)).mode & 0o111 ? "100755" : "100644";
      await run(["update-index", "--add", "--cacheinfo", `${mode},${hashed.stdout.trim()},${change.path}`]);
    }
    const tree = (await run(["write-tree"])).stdout.trim();
    const commit = (await run(["commit-tree", tree, "-p", baseSha, "-m", message])).stdout.trim();
    return commit;
  } finally {
    await rm(index, { force: true });
  }
}

function ignored(path: string): boolean {
  return path === TASK_PREFIX || path.startsWith(`${TASK_PREFIX}/`);
}

async function walkFiles(root: string): Promise<string[]> {
  const out: string[] = [];
  async function visit(dir: string, prefix: string): Promise<void> {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name === ".git") continue;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (ignored(path)) continue;
      const abs = join(dir, entry.name);
      if (entry.isDirectory()) await visit(abs, path);
      else if (entry.isFile()) out.push(path);
    }
  }
  await visit(root, "");
  return out;
}
