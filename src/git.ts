import { exec, mustExec, type ExecResult } from "./util.js";

const GIT_CONFIG = [
  "-c",
  "user.name=Specstar",
  "-c",
  "user.email=specstar@localhost",
  "-c",
  "commit.gpgsign=false",
  "-c",
  "safe.directory=*",
  "-c",
  "advice.detachedHead=false",
];

export function gitEnv(extra?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return {
    ...process.env,
    ...extra,
    GIT_AUTHOR_NAME: "Specstar",
    GIT_AUTHOR_EMAIL: "specstar@localhost",
    GIT_COMMITTER_NAME: "Specstar",
    GIT_COMMITTER_EMAIL: "specstar@localhost",
    GIT_TERMINAL_PROMPT: "0",
    GIT_MERGE_AUTOEDIT: "no",
  };
}

export async function git(
  repo: string | undefined,
  args: string[],
  opts: { timeoutMs?: number; allowFail?: boolean; env?: NodeJS.ProcessEnv } = {},
): Promise<ExecResult> {
  const result = await exec("git", [...GIT_CONFIG, ...args], {
    cwd: repo,
    env: gitEnv(opts.env),
    timeoutMs: opts.timeoutMs,
  });
  if (!opts.allowFail && result.code !== 0) {
    mustExec(result, `git ${args[0] ?? ""}`.trim());
  }
  return result;
}

export async function hasGit(repo: string): Promise<boolean> {
  const result = await git(repo, ["rev-parse", "--is-inside-work-tree"], { allowFail: true });
  return result.code === 0 && result.stdout.trim() === "true";
}

export async function headSha(repo: string): Promise<string | null> {
  const result = await git(repo, ["rev-parse", "HEAD"], { allowFail: true });
  if (result.code !== 0) return null;
  return result.stdout.trim();
}

export async function branchName(repo: string): Promise<string> {
  const result = await git(repo, ["rev-parse", "--abbrev-ref", "HEAD"], { allowFail: true });
  if (result.code !== 0) return "";
  return result.stdout.trim();
}

export async function ensureIdentity(repo: string): Promise<void> {
  await git(repo, ["config", "user.name", "Specstar"]);
  await git(repo, ["config", "user.email", "specstar@localhost"]);
}

export async function commitPaths(repo: string, paths: string[], message: string): Promise<string> {
  await git(repo, ["add", "--", ...paths]);
  const status = await git(repo, ["status", "--porcelain", "--", ...paths]);
  if (!status.stdout.trim()) {
    const head = await headSha(repo);
    if (!head) throw new Error("nothing to commit and repository has no HEAD");
    return head;
  }
  await git(repo, ["commit", "-m", message]);
  const sha = await headSha(repo);
  if (!sha) throw new Error("commit did not produce HEAD");
  return sha;
}

export async function commitAll(repo: string, message: string): Promise<string | null> {
  const status = await git(repo, ["status", "--porcelain"]);
  if (!status.stdout.trim()) return null;
  await git(repo, ["add", "-A"]);
  const after = await git(repo, ["status", "--porcelain"]);
  if (!after.stdout.trim()) return null;
  await git(repo, ["commit", "-m", message]);
  return headSha(repo);
}

export async function showFile(repo: string, rev: string, file: string): Promise<string | null> {
  const result = await git(repo, ["show", `${rev}:${file}`], { allowFail: true });
  if (result.code !== 0) return null;
  return result.stdout;
}

export async function listRefs(repo: string, prefix: string): Promise<Array<{ sha: string; ref: string }>> {
  const result = await git(repo, ["for-each-ref", "--format=%(objectname) %(refname)", prefix], {
    allowFail: true,
  });
  if (result.code !== 0 || !result.stdout.trim()) return [];
  return result.stdout
    .trim()
    .split("\n")
    .map((line) => {
      const space = line.indexOf(" ");
      return { sha: line.slice(0, space), ref: line.slice(space + 1) };
    });
}

export async function updateRef(repo: string, ref: string, sha: string): Promise<void> {
  await git(repo, ["update-ref", ref, sha]);
}

export async function revParse(repo: string, rev: string): Promise<string> {
  const result = await git(repo, ["rev-parse", rev]);
  return result.stdout.trim();
}

export async function nameOnlyDiff(repo: string, from: string, to: string): Promise<string[]> {
  const result = await git(repo, ["diff", "--name-status", from, to]);
  return result.stdout
    .split("\n")
    .map((line) => line.trimEnd())
    .filter(Boolean);
}

export async function promptsCommit(repo: string): Promise<string | null> {
  const result = await git(repo, ["log", "-1", "--format=%H", "--", ".specstar/prompts"], {
    allowFail: true,
  });
  if (result.code !== 0) return null;
  const sha = result.stdout.trim();
  return sha || null;
}

export async function worktreeAdd(repo: string, dest: string, sha: string): Promise<void> {
  await git(repo, ["worktree", "add", "--detach", dest, sha]);
}

export async function worktreeRemove(repo: string, dest: string): Promise<void> {
  await git(repo, ["worktree", "remove", "--force", dest], { allowFail: true });
  await git(repo, ["worktree", "prune"], { allowFail: true });
}

export async function porcelain(repo: string): Promise<string> {
  const result = await git(repo, ["status", "--porcelain"]);
  return result.stdout;
}

export async function remoteList(repo: string): Promise<string[]> {
  const result = await git(repo, ["remote"], { allowFail: true });
  if (result.code !== 0 || !result.stdout.trim()) return [];
  return result.stdout.trim().split("\n").filter(Boolean);
}

export async function showRefs(repo: string): Promise<string[]> {
  const result = await git(repo, ["show-ref"], { allowFail: true });
  if (result.code !== 0 || !result.stdout.trim()) return [];
  return result.stdout.trim().split("\n");
}
