import { spawn } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
export const SPECSTAR = join(ROOT, "dist", "cli.js");

export function run(cmd, args, { cwd, env, input } = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      cwd,
      env: env ? { ...process.env, ...env } : process.env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      resolve({ code: 127, stdout, stderr: stderr + error.message });
    });
    child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
    if (input !== undefined) child.stdin.end(input);
    else child.stdin.end();
  });
}

export function specstar(args, opts = {}) {
  const command = args[0];
  const runsAgents = command === "feature" || command === "approve" || command === "serve" || command === "start";
  const argv =
    runsAgents && !opts.dockerRequired && !args.includes("--unsafe-local") ? [...args, "--unsafe-local"] : args;
  return run(process.execPath, [SPECSTAR, ...argv], opts);
}

export function git(repo, args, opts = {}) {
  return run(
    "git",
    [
      "-c",
      "user.name=Specstar",
      "-c",
      "user.email=specstar@localhost",
      "-c",
      "commit.gpgsign=false",
      "-c",
      "safe.directory=*",
      ...args,
    ],
    { cwd: repo, ...opts },
  );
}

export async function tempDir(prefix = "specstar-") {
  return mkdtemp(join(tmpdir(), prefix));
}

export async function remove(dir) {
  await rm(dir, { recursive: true, force: true });
}

export function jsonBlock(stdout) {
  const trimmed = stdout.trim();
  if (!trimmed) throw new Error("expected JSON on stdout");
  return JSON.parse(trimmed);
}

export async function writeJson(file, value) {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(value, null, 2) + "\n");
}

export async function setConfig(repo, replacements) {
  const path = join(repo, ".specstar", "config.toml");
  let text = await readFile(path, "utf8");
  for (const [from, to] of replacements) {
    const pattern = new RegExp(`^${from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "m");
    if (!pattern.test(text)) throw new Error(`config line not found: ${from}`);
    text = text.replace(pattern, to);
  }
  await writeFile(path, text);
  await git(repo, ["add", ".specstar/config.toml"]);
  const dirty = await git(repo, ["status", "--porcelain", "--", ".specstar/config.toml"]);
  if (dirty.stdout.trim()) {
    await git(repo, ["commit", "-m", "test: adjust specstar config"]);
  }
}

export function featureBody({ title, criteria, contract, anchors }) {
  return `---
title: "${title}"
supersedes: []
revision: 1
---

# ${title}

## Success criteria

${criteria.map((line) => `- ${line}`).join("\n")}

## Observable runtime contract

${contract.map((line) => `- ${line}`).join("\n")}

## Anchors

${anchors.map((line) => `- ${line}`).join("\n")}
`;
}

export async function initRepoWithDecoy(dir) {
  await git(dir, ["init", "-b", "main"]);
  await writeFile(join(dir, "README.md"), "fixture\n");
  await git(dir, ["add", "README.md"]);
  await git(dir, ["commit", "-m", "main"]);
  await git(dir, ["checkout", "-b", "decoy"]);
  await writeFile(join(dir, "secret.txt"), "SIBLING_SECRET_BLOB_xyz\n");
  await git(dir, ["add", "secret.txt"]);
  await git(dir, ["commit", "-m", "decoy-secret"]);
  const commit = (await git(dir, ["rev-parse", "HEAD"])).stdout.trim();
  const blob = (await git(dir, ["rev-parse", "HEAD:secret.txt"])).stdout.trim();
  await git(dir, ["update-ref", "refs/specstar/sibling/decoy", commit]);
  await git(dir, ["checkout", "main"]);
  return { commit, blob };
}
