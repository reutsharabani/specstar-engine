import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

export class SpecstarError extends Error {
  readonly code: string;
  readonly details: unknown;

  constructor(message: string, code: string, details?: unknown) {
    super(message);
    this.name = "SpecstarError";
    this.code = code;
    this.details = details;
  }
}

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

export function packageRoot(): string {
  return dirname(fileURLToPath(new URL("../package.json", import.meta.url)));
}

export function shortId(bytes = 3): string {
  return randomBytes(bytes).toString("hex");
}

export function nowIso(): string {
  return new Date().toISOString();
}

export async function writeJson(file: string, data: unknown): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  await writeFile(tmp, JSON.stringify(data, null, 2) + "\n");
  await rename(tmp, file);
}

export async function readJson<T>(file: string): Promise<T> {
  const raw = await readFile(file, "utf8");
  return JSON.parse(raw) as T;
}

export function exec(
  cmd: string,
  args: string[],
  opts: {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    input?: string;
    timeoutMs?: number;
  } = {},
): Promise<ExecResult> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      cwd: opts.cwd,
      env: opts.env ?? process.env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (result: ExecResult) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    const timer =
      opts.timeoutMs && opts.timeoutMs > 0
        ? setTimeout(() => {
            child.kill("SIGKILL");
            finish({
              code: 124,
              stdout,
              stderr: stderr + `\ntimed out after ${opts.timeoutMs}ms`,
            });
          }, opts.timeoutMs)
        : undefined;
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", (error: NodeJS.ErrnoException) => {
      if (timer) clearTimeout(timer);
      finish({
        code: error.code === "ENOENT" ? 127 : 1,
        stdout,
        stderr: stderr + error.message,
      });
    });
    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      finish({ code: code ?? 1, stdout, stderr });
    });
    if (opts.input !== undefined) {
      child.stdin.end(opts.input);
    } else {
      child.stdin.end();
    }
  });
}

export function mustExec(
  result: ExecResult,
  what: string,
): ExecResult {
  if (result.code !== 0) {
    throw new SpecstarError(
      `${what} failed (${result.code}): ${result.stderr.trim() || result.stdout.trim()}`,
      "command_failed",
      { stderr: result.stderr, stdout: result.stdout },
    );
  }
  return result;
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

export function padId(n: number): string {
  return String(n).padStart(4, "0");
}

export function assertSlug(slug: string): void {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
    throw new SpecstarError(
      `slug '${slug}' must be lowercase words separated by hyphens`,
      "invalid_slug",
    );
  }
}
