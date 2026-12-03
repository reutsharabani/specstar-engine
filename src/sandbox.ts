import { mkdtemp, copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startEgressProxy } from "./egress.js";
import { buildCliInvocation } from "./runners.js";
import {
  mergeOllamaConfig,
  OLLAMA_RELAY_PORT,
  OLLAMA_SOCKET_DIR,
  ollamaTag,
  startOllamaSocket,
  wrapWithRelay,
} from "./ollama.js";
import { exec, freePort, packageRoot, SpecstarError, type ExecResult } from "./util.js";

export const UNSAFE_LOCAL_WARNING =
  "WARNING: --unsafe-local is set. Agents run on this machine, outside Docker, with no container and no network boundary. Do not use this on a repository you do not trust.";

export const DOCKER_REQUIRED =
  "Docker is required to run agents (the container network is off unless network = \"egress\"). The daemon is not available. Pass --unsafe-local to run outside a container. That mode is for dev and CI only.";

let unsafeWarned = false;

export function unsafeLocalRequested(): boolean {
  return process.env.SPECSTAR_UNSAFE_LOCAL === "1";
}

export function warnUnsafeLocal(): void {
  if (!unsafeLocalRequested() || unsafeWarned) return;
  unsafeWarned = true;
  process.stderr.write(`${UNSAFE_LOCAL_WARNING}\n`);
}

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
  exec(command: string, args: string[], env?: Record<string, string>): Promise<ExecResult>;
  applyScripted(action: ScriptedPayload): Promise<ExecResult>;
}

/** Per-agent run limit. Override with SPECSTAR_AGENT_TIMEOUT_MS (slow free models). */
export function agentTimeoutMs(): number {
  const value = Number(process.env.SPECSTAR_AGENT_TIMEOUT_MS);
  return Number.isFinite(value) && value >= 10000 ? value : 300000;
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
  network?: "none" | "egress";
  proxy?: string;
  egressHosts?: string[];
  env?: Record<string, string>;
  /** Extra host:container mounts, e.g. the Ollama unix socket directory. */
  mounts?: string[];
}): string[] {
  const network = input.network ?? "none";
  const args = ["docker", "run", "--rm", "--network", network === "none" ? "none" : "bridge"];
  if (network === "egress") {
    const proxy = input.proxy ?? "http://specstar-proxy:9";
    args.push("--add-host", "specstar-proxy:host-gateway");
    for (const key of ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"]) {
      args.push("-e", `${key}=${proxy}`);
    }
    args.push("-e", "NO_PROXY=localhost,127.0.0.1");
    if (input.egressHosts && input.egressHosts.length > 0) {
      args.push("-e", `SPECSTAR_EGRESS_HOSTS=${input.egressHosts.join(",")}`);
    }
  }
  for (const [key, value] of Object.entries(input.env ?? {})) {
    args.push("-e", `${key}=${value}`);
  }
  for (const mount of input.mounts ?? []) args.push("-v", mount);
  args.push(
    "-e",
    `SPECSTAR_SANDBOX_PORT=${input.port}`,
    "-e",
    `PORT=${input.port}`,
    "-v",
    `${input.cloneDir}:/work`,
    "-w",
    "/work",
    input.image,
    ...input.command,
  );
  return args;
}

export async function describeSandbox(): Promise<{
  dockerAvailable: boolean;
  dockerfile: string;
  network: "none";
  fallback: null;
  commands: { scripted: string[]; claude: string[]; codex: string[]; opencode: string[] };
  egress: { scripted: string[] };
  ollama: { opencode: string[] };
}> {
  const available = await dockerAvailable();
  const dockerfile = join(packageRoot(), "sandbox", "Dockerfile");
  const example = {
    image: "specstar-sandbox:m1",
    cloneDir: "/path/to/agent-tree",
    port: 43111,
    network: "none" as const,
  };
  const claude = buildCliInvocation("claude", "MODEL", "PROMPT");
  const codex = buildCliInvocation("codex", "MODEL", "PROMPT");
  const opencode = buildCliInvocation("opencode", "MODEL", "PROMPT");
  return {
    dockerAvailable: available,
    dockerfile,
    network: "none",
    fallback: null,
    commands: {
      scripted: dockerRunArgs({ ...example, command: ["node", ".specstar/task/entry.cjs"] }),
      claude: dockerRunArgs({ ...example, command: [claude.command, ...claude.args] }),
      codex: dockerRunArgs({ ...example, command: [codex.command, ...codex.args] }),
      opencode: dockerRunArgs({ ...example, env: opencode.env, command: [opencode.command, ...opencode.args] }),
    },
    ollama: {
      opencode: dockerRunArgs({
        ...example,
        env: opencode.env,
        mounts: [`/tmp/specstar-ollama-XXXX:${OLLAMA_SOCKET_DIR}`],
        command: wrapWithRelay([opencode.command, ...opencode.args]),
      }),
    },
    egress: {
      scripted: dockerRunArgs({
        ...example,
        network: "egress",
        proxy: "http://specstar-proxy:9",
        egressHosts: ["opencode.ai"],
        command: ["node", ".specstar/task/entry.cjs"],
      }),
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
  if (unsafeLocalRequested()) {
    warnUnsafeLocal();
    const local = await exec("sh", ["-c", 'printf %s "$SPECSTAR_SANDBOX_PORT"'], {
      env: { ...process.env, SPECSTAR_SANDBOX_PORT: String(port), PORT: String(port) },
    });
    return {
      dockerAvailable: available,
      dockerExecuted: false,
      localExecuted: local.code === 0,
      port,
      echoed: local.stdout.trim(),
      command,
      note: "unsafe-local: Docker was not used. Agents would run on this machine.",
    };
  }
  if (!available) {
    return {
      dockerAvailable: false,
      dockerExecuted: false,
      localExecuted: false,
      port,
      echoed: "",
      command,
      note: DOCKER_REQUIRED,
    };
  }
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

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export async function createSandbox(input: {
  mode: "docker" | "local";
  port: number;
  cloneDir: string;
  dockerAvailable: boolean;
  fallbackReason?: string;
  image?: string;
  network?: "none" | "egress" | "ollama";
  egressHosts?: string[];
  ollamaUrl?: string;
  remote?: { host: string; user: string; identity: string };
}): Promise<Sandbox> {
  const image = input.image ?? "specstar-sandbox:m1";
  const network = input.network ?? "none";
  const egressHosts = input.egressHosts ?? [];
  const ollamaUrl = input.ollamaUrl ?? "http://127.0.0.1:11434";
  let lastCommand: string[] = [];
  const envFor = (base: NodeJS.ProcessEnv): NodeJS.ProcessEnv => ({
    ...base,
    SPECSTAR_SANDBOX_PORT: String(input.port),
    PORT: String(input.port),
  });

  async function runInDocker(command: string[], env?: Record<string, string>): Promise<ExecResult> {
    if (network === "egress" && egressHosts.length === 0) {
      throw new SpecstarError(
        'network = "egress" needs egress_hosts, for example "api.anthropic.com,api.openai.com". Refusing to open unrestricted outbound access.',
        "egress_hosts_required",
      );
    }
    await ensureDockerImage(image);
    const tag = modelTag(command);
    if (network === "ollama" && tag) {
      // Container stays on --network none. It sees one unix socket that reaches ollama_url, nothing else.
      const socket = await startOllamaSocket(ollamaUrl);
      try {
        const argv = dockerRunArgs({
          image,
          cloneDir: input.cloneDir,
          port: input.port,
          command: wrapWithRelay(command),
          network: "none",
          mounts: [`${socket.dir}:${OLLAMA_SOCKET_DIR}`],
          env: {
            ...env,
            OPENCODE_CONFIG_CONTENT: mergeOllamaConfig(env?.OPENCODE_CONFIG_CONTENT, `http://127.0.0.1:${OLLAMA_RELAY_PORT}/v1`, tag),
          },
        });
        lastCommand = argv;
        return await exec(argv[0], argv.slice(1), { timeoutMs: agentTimeoutMs() });
      } finally {
        await socket.close();
      }
    }
    if (network === "egress") {
      const proxy = await startEgressProxy(egressHosts);
      try {
        const argv = dockerRunArgs({
          image,
          cloneDir: input.cloneDir,
          port: input.port,
          command,
          network,
          proxy: `http://specstar-proxy:${proxy.port}`,
          egressHosts,
          env,
        });
        lastCommand = argv;
        return await exec(argv[0], argv.slice(1), { timeoutMs: agentTimeoutMs() });
      } finally {
        await proxy.close();
      }
    }
    const argv = dockerRunArgs({
      image,
      cloneDir: input.cloneDir,
      port: input.port,
      command,
      network: "none",
      env,
    });
    lastCommand = argv;
    return exec(argv[0], argv.slice(1), { timeoutMs: agentTimeoutMs() });
  }

  // Outside Docker (unsafe-local or an SSH builder) Ollama is reached directly at ollama_url.
  const directEnv = (command: string[], env?: Record<string, string>): Record<string, string> | undefined => {
    const tag = network === "ollama" ? modelTag(command) : undefined;
    if (!tag) return env;
    return {
      ...env,
      OPENCODE_CONFIG_CONTENT: mergeOllamaConfig(env?.OPENCODE_CONFIG_CONTENT, `${ollamaUrl.replace(/\/$/, "")}/v1`, tag),
    };
  };

  return {
    mode: input.mode,
    port: input.port,
    cloneDir: input.cloneDir,
    dockerAvailable: input.dockerAvailable,
    fallbackReason: input.fallbackReason,
    get lastCommand() {
      return lastCommand;
    },
    async exec(command: string, args: string[], envIn?: Record<string, string>): Promise<ExecResult> {
      const env = input.mode === "docker" ? envIn : directEnv([command, ...args], envIn);
      if (input.remote?.host && input.mode !== "docker") {
        const target = input.remote.user ? `${input.remote.user}@${input.remote.host}` : input.remote.host;
        const envPrefix = Object.entries(env ?? {}).map(([key, value]) => `${key}=${shellQuote(value)} `).join("");
        const remoteCmd = `cd ${shellQuote(input.cloneDir)} && ${envPrefix}${shellQuote(command)} ${args.map(shellQuote).join(" ")}`;
        const sshArgs = ["-o", "BatchMode=yes"];
        if (input.remote.identity) sshArgs.push("-i", input.remote.identity);
        sshArgs.push(target, "bash", "-lc", remoteCmd);
        lastCommand = ["ssh", ...sshArgs];
        return exec("ssh", sshArgs, { env: envFor(process.env), timeoutMs: 300000 });
      }
      if (input.mode === "docker") return runInDocker([command, ...args], env);
      lastCommand = [command, ...args];
      return exec(command, args, {
        cwd: input.cloneDir,
        env: envFor({ ...process.env, ...env }),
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
      if (input.mode === "docker") return runInDocker(["node", ".specstar/task/entry.cjs"]);
      lastCommand = [process.execPath, entryDest];
      return exec(process.execPath, [entryDest], {
        cwd: input.cloneDir,
        env: envFor(process.env),
        timeoutMs: 180000,
      });
    },
  };
}

function modelTag(command: string[]): string | undefined {
  const at = command.indexOf("--model");
  return at >= 0 ? ollamaTag(command[at + 1] ?? "") : undefined;
}
