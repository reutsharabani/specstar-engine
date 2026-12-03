import { mkdtemp, rm } from "node:fs/promises";
import { chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect, createServer, type Server } from "node:net";

/**
 * Default local model. qwen3:8b: tool calling that OpenCode can drive, about 5 GB,
 * runs on a 16 GB laptop (CPU is slow; a GPU is the real fix). Change it here only.
 */
export const OLLAMA_MODEL_TAG = "qwen3:8b";
export const OLLAMA_MODEL = `ollama/${OLLAMA_MODEL_TAG}`;
export const OLLAMA_URL = "http://127.0.0.1:11434";
/** Where the container sees Ollama, through the relay. */
export const OLLAMA_RELAY_PORT = 11434;
export const OLLAMA_SOCKET_DIR = "/run/specstar";
export const OLLAMA_SOCKET_NAME = "ollama.sock";

export type OllamaState = "ok" | "unreachable" | "missing-model";
export interface OllamaCheck {
  state: OllamaState;
  url: string;
  tag: string;
  message: string;
  fix: string;
}

export function ollamaTag(model: string): string | undefined {
  return model.startsWith("ollama/") ? model.slice("ollama/".length) : undefined;
}

export async function checkOllama(url: string, tag: string, timeoutMs = 3000): Promise<OllamaCheck> {
  const base = { url, tag };
  try {
    const response = await fetch(new URL("/api/tags", url), { signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const body = (await response.json()) as { models?: Array<{ name?: string; model?: string }> };
    const names = (body.models ?? []).flatMap((m) => [m.name, m.model]).filter(Boolean) as string[];
    const wanted = tag.includes(":") ? tag : `${tag}:latest`;
    if (names.includes(wanted)) return { ...base, state: "ok", message: `Ollama at ${url} has ${tag}`, fix: "" };
    return {
      ...base,
      state: "missing-model",
      message: `Ollama is up at ${url} but ${tag} is not pulled`,
      fix: `ollama pull ${tag}`,
    };
  } catch {
    return {
      ...base,
      state: "unreachable",
      message: `Ollama is not reachable at ${url}`,
      fix: "install Ollama (https://ollama.com), run `ollama serve`, then `ollama pull " + tag + "`",
    };
  }
}

export function opencodeOllamaConfig(baseURL: string, tag: string): Record<string, unknown> {
  return {
    provider: {
      ollama: {
        npm: "@ai-sdk/openai-compatible",
        name: "Ollama",
        options: { baseURL },
        models: { [tag]: { name: tag } },
      },
    },
  };
}

/** Merge an Ollama provider into an OPENCODE_CONFIG_CONTENT JSON string. */
export function mergeOllamaConfig(existing: string | undefined, baseURL: string, tag: string): string {
  let base: Record<string, unknown> = {};
  try {
    if (existing) base = JSON.parse(existing) as Record<string, unknown>;
  } catch {
    base = {};
  }
  return JSON.stringify({ ...base, ...opencodeOllamaConfig(baseURL, tag) });
}

/** Node one-liner run inside the container: 127.0.0.1:11434 -> the mounted unix socket. */
export const RELAY_SCRIPT =
  `const n=require("net");n.createServer(c=>{const u=n.connect("${OLLAMA_SOCKET_DIR}/${OLLAMA_SOCKET_NAME}");` +
  `c.pipe(u);u.pipe(c);u.on("error",()=>c.destroy());c.on("error",()=>u.destroy())}).listen(${OLLAMA_RELAY_PORT},"127.0.0.1")`;

export function wrapWithRelay(command: string[]): string[] {
  return ["sh", "-c", `node -e '${RELAY_SCRIPT}' & exec "$@"`, "sh", ...command];
}

/**
 * Host side of the relay: a unix socket that forwards to one fixed Ollama address.
 * The container keeps `--network none` and sees only this socket.
 */
export async function startOllamaSocket(url: string): Promise<{ dir: string; close: () => Promise<void> }> {
  const target = new URL(url);
  if (target.protocol !== "http:") throw new Error(`ollama_url must be http://host:port, got ${url}`);
  const host = target.hostname;
  const port = Number(target.port || 80);
  const dir = await mkdtemp(join(tmpdir(), "specstar-ollama-"));
  await chmod(dir, 0o755);
  const path = join(dir, OLLAMA_SOCKET_NAME);
  const server: Server = createServer((client) => {
    const upstream = connect(port, host);
    client.pipe(upstream);
    upstream.pipe(client);
    upstream.on("error", () => client.destroy());
    client.on("error", () => upstream.destroy());
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(path, () => resolve());
  });
  await chmod(path, 0o666);
  return {
    dir,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(dir, { recursive: true, force: true });
    },
  };
}
