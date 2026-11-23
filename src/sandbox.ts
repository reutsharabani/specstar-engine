import { mkdtemp, copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildCliInvocation } from "./runners.js";
import { exec, freePort, packageRoot, type ExecResult } from "./util.js";

export interface ScriptedPayload {
  ok?: boolean;
  summary?: string;
  anchors?: string[];
  files?: Array<{ path: string; contents: string; mode?: string }>;
  risk?: string;
  specSuggestion?: string;
  commit?: boolean;
  commitMessage?: string;
}

export interface Sandbox {
  mode: "docker" | "local";
  port: number;
  cloneDir: string;
  dockerAvailable: boolean;
  fallbackReason?: string;
  lastCommand: string[];
  exec(command: string, args: string[]): Promise<ExecResult>;
  applyScripted(action: ScriptedPayload): Promise<ExecResult>;
}

export async function dockerAvailable(): Promise<boolean> {
  const result = await exec("docker", ["info"], { timeoutMs: 8000 });
  return result.code === 0;
}

export function dockerRunArgs(input: {
  image: string;
  cloneDir: string;
  port: number;
  command: string[];
}): string[] {
  return [
    "docker",
    "run",
    "--rm",
    "--network",
    "bridge",
    "-e",
    `SPECSTAR_SANDBOX_PORT=${input.port}`,
    "-e",
    `PORT=${input.port}`,
    "-p",
    `${input.port}:${input.port}`,
    "-v",
    `${input.cloneDir}:/work`,
    "-w",
    "/work",
    input.image,
    ...input.command,
  ];
}

export async function describeSandbox(): Promise<{
  dockerAvailable: boolean;
  dockerfile: string;
  fallback: "local" | null;
  commands: { scripted: string[]; claude: string[]; codex: string[]; opencode: string[] };
}> {
  const available = await dockerAvailable();
  const dockerfile = join(packageRoot(), "sandbox", "Dockerfile");
  const example = {
    image: "specstar-sandbox:m1",
    cloneDir: "/path/to/agent-clone",
    port: 43111,
  };
  const claude = buildCliInvocation("claude", "MODEL", "PROMPT");
  const codex = buildCliInvocation("codex", "MODEL", "PROMPT");
  const opencode = buildCliInvocation("opencode", "MODEL", "PROMPT");
  return {
    dockerAvailable: available,
    dockerfile,
    fallback: available ? null : "local",
    commands: {
      scripted: dockerRunArgs({ ...example, command: ["node", ".specstar/task/entry.cjs"] }),
      claude: dockerRunArgs({ ...example, command: [claude.command, ...claude.args] }),
      codex: dockerRunArgs({ ...example, command: [codex.command, ...codex.args] }),
      opencode: dockerRunArgs({ ...example, command: [opencode.command, ...opencode.args] }),
    },
  };
}

export async function probeSandbox(): Promise<{
  dockerAvailable: boolean;
  dockerExecuted: boolean;
  localExecuted: boolean;
  port: number;
  echoed: string;
  command: string[];
  note: string;
}> {
  const available = await dockerAvailable();
  const port = await freePort();
  const command = dockerRunArgs({
    image: "specstar-sandbox:m1",
    cloneDir: "/path/to/agent-clone",
    port,
    command: ["sh", "-c", 'printf %s "$SPECSTAR_SANDBOX_PORT"'],
  });
  if (available) {
    const dir = await mkdtemp(join(tmpdir(), "specstar-probe-"));
    try {
      await ensureDockerImage("specstar-sandbox:m1");
      const argv = dockerRunArgs({
        image: "specstar-sandbox:m1",
        cloneDir: dir,
        port,
        command: ["sh", "-c", 'printf %s "$SPECSTAR_SANDBOX_PORT"'],
      });
      const result = await exec(argv[0], argv.slice(1), { timeoutMs: 180000 });
      return {
        dockerAvailable: true,
        dockerExecuted: result.code === 0,
        localExecuted: false,
        port,
        echoed: result.stdout.trim(),
        command: argv,
        note: result.code === 0 ? "docker sandbox executed" : result.stderr,
      };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
  const local = await exec("sh", ["-c", 'printf %s "$SPECSTAR_SANDBOX_PORT"'], {
    env: { ...process.env, SPECSTAR_SANDBOX_PORT: String(port), PORT: String(port) },
  });
  return {
    dockerAvailable: false,
    dockerExecuted: false,
    localExecuted: local.code === 0,
    port,
    echoed: local.stdout.trim(),
    command,
    note: "Docker daemon unavailable; verified the docker run argv and executed the local sandbox fallback.",
  };
}

export async function readDockerfile(): Promise<string> {
  return readFile(join(packageRoot(), "sandbox", "Dockerfile"), "utf8");
}

export async function ensureDockerImage(image: string): Promise<void> {
  const existing = await exec("docker", ["image", "inspect", image], { timeoutMs: 15000 });
  if (existing.code === 0) return;
  const dockerfile = join(packageRoot(), "sandbox", "Dockerfile");
  const context = join(packageRoot(), "sandbox");
  const built = await exec(
    "docker",
    ["build", "-t", image, "-f", dockerfile, context],
    { timeoutMs: 300000 },
  );
  if (built.code !== 0) {
    throw new Error(`docker build failed: ${built.stderr || built.stdout}`);
  }
}

export async function createSandbox(input: {
  mode: "docker" | "local";
  port: number;
  cloneDir: string;
  dockerAvailable: boolean;
  fallbackReason?: string;
  image?: string;
}): Promise<Sandbox> {
  const image = input.image ?? "specstar-sandbox:m1";
  let lastCommand: string[] = [];
  const envFor = (base: NodeJS.ProcessEnv): NodeJS.ProcessEnv => ({
    ...base,
    SPECSTAR_SANDBOX_PORT: String(input.port),
    PORT: String(input.port),
  });

  return {
    mode: input.mode,
    port: input.port,
    cloneDir: input.cloneDir,
    dockerAvailable: input.dockerAvailable,
    fallbackReason: input.fallbackReason,
    get lastCommand() {
      return lastCommand;
    },
    async exec(command: string, args: string[]): Promise<ExecResult> {
      if (input.mode === "docker") {
        await ensureDockerImage(image);
        const argv = dockerRunArgs({
          image,
          cloneDir: input.cloneDir,
          port: input.port,
          command: [command, ...args],
        });
        lastCommand = argv;
        return exec(argv[0], argv.slice(1), { timeoutMs: 300000 });
      }
      lastCommand = [command, ...args];
      return exec(command, args, {
        cwd: input.cloneDir,
        env: envFor(process.env),
        timeoutMs: 300000,
      });
    },
    async applyScripted(action: ScriptedPayload): Promise<ExecResult> {
      const taskDir = join(input.cloneDir, ".specstar", "task");
      await mkdir(taskDir, { recursive: true });
      await writeFile(join(taskDir, "action.json"), JSON.stringify(action));
      const entrySrc = join(packageRoot(), "sandbox", "entry.cjs");
      const entryDest = join(taskDir, "entry.cjs");
      await copyFile(entrySrc, entryDest);
      if (input.mode === "docker") {
        await ensureDockerImage(image);
        const argv = dockerRunArgs({
          image,
          cloneDir: input.cloneDir,
          port: input.port,
          command: ["node", ".specstar/task/entry.cjs"],
        });
        lastCommand = argv;
        return exec(argv[0], argv.slice(1), { timeoutMs: 180000 });
      }
      lastCommand = [process.execPath, entryDest];
      return exec(process.execPath, [entryDest], {
        cwd: input.cloneDir,
        env: envFor(process.env),
        timeoutMs: 180000,
      });
    },
  };
}
