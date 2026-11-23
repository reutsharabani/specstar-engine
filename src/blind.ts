import { appendFile, mkdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { git, remoteList, showRefs } from "./git.js";

export interface BlindClone {
  path: string;
  command: string[];
  base: string;
  remotes: string[];
  refs: string[];
}

/**
 * Clone a single branch through the normal transport so sibling commits are
 * absent from the destination object store, then drop origin so the agent
 * cannot fetch them later.
 */
export async function blindClone(sourceRepo: string, dest: string, branch: string): Promise<BlindClone> {
  await rm(dest, { recursive: true, force: true });
  await mkdir(dirname(dest), { recursive: true });
  const command = ["clone", "--no-local", "--single-branch", "--branch", branch, sourceRepo, dest];
  await git(undefined, command);
  await git(dest, ["remote", "remove", "origin"]);
  const exclude = join(dest, ".git", "info", "exclude");
  await mkdir(dirname(exclude), { recursive: true });
  await appendFile(exclude, "\n.specstar/task/\n");
  const base = (await git(dest, ["rev-parse", "HEAD"])).stdout.trim();
  return {
    path: dest,
    command: ["git", ...command],
    base,
    remotes: await remoteList(dest),
    refs: await showRefs(dest),
  };
}
