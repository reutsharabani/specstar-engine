import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  asBoolean,
  asNumber,
  asString,
  asTable,
  parseToml,
  stringifyToml,
  type TomlTable,
} from "./toml.js";
import { OLLAMA_MODEL, OLLAMA_URL } from "./ollama.js";
import { SpecstarError } from "./util.js";

export const AGENT_NAMES = ["sanity", "implementor", "tester", "verifier"] as const;
export type AgentName = (typeof AGENT_NAMES)[number];
export type RunnerKind = "scripted" | "claude" | "codex" | "opencode";
export type Risk = "low" | "medium" | "high";
export type MaxRisk = "none" | Risk;
export type SandboxMode = "auto" | "docker" | "local";
export type NetworkMode = "none" | "egress" | "ollama";
export type SpecRewrite = "modify" | "off";

export interface AgentConfig {
  model: string;
  runner: RunnerKind;
  prompt: string;
}

export interface OwnershipConfig {
  implementorForbidden: string[];
  testerRoot: string;
}

export interface RemoteConfig {
  transport: "local" | "ssh";
  host: string;
  user: string;
  identity: string;
}

export interface Config {
  port: number;
  baseBranch: string;
  sandbox: SandboxMode;
  autoApprovePlans: boolean;
  specRewrite: SpecRewrite;
  autoMergeMaxRisk: MaxRisk;
  maxAutoRounds: number;
  testTimeoutMs: number;
  fallbackRunner: "scripted";
  network: NetworkMode;
  ollamaUrl: string;
  egressHosts: string[];
  ownership: OwnershipConfig;
  remote: RemoteConfig;
  agents: Record<AgentName, AgentConfig>;
}

export const FREE_MODEL = "opencode/big-pickle";
export const DEFAULT_MODEL = OLLAMA_MODEL;
export type Preset = "ollama" | "cloud-free";
export const PRESETS = new Set<Preset>(["ollama", "cloud-free"]);

const RUNNERS = new Set<RunnerKind>(["scripted", "claude", "codex", "opencode"]);
const RISKS = new Set<MaxRisk>(["none", "low", "medium", "high"]);
const SANDBOXES = new Set<SandboxMode>(["auto", "docker", "local"]);
const NETWORKS = new Set<NetworkMode>(["none", "egress", "ollama"]);
const REWRITES = new Set<SpecRewrite>(["modify", "off"]);

export function configPath(repo: string): string {
  return join(repo, ".specstar", "config.toml");
}

export function defaultConfig(preset: Preset = "ollama"): Config {
  const cloud = preset === "cloud-free";
  const agent = (name: AgentName): AgentConfig => ({
    model: cloud ? FREE_MODEL : DEFAULT_MODEL,
    runner: "opencode",
    prompt: `.specstar/prompts/${name}.md`,
  });
  return {
    port: 4310,
    baseBranch: "main",
    sandbox: "auto",
    autoApprovePlans: false,
    specRewrite: "modify",
    autoMergeMaxRisk: "none",
    maxAutoRounds: 3,
    testTimeoutMs: 600000,
    fallbackRunner: "scripted",
    network: cloud ? "egress" : "ollama",
    ollamaUrl: OLLAMA_URL,
    egressHosts: cloud ? ["opencode.ai"] : [],
    ownership: {
      implementorForbidden: ["tests", "features", ".specstar"],
      testerRoot: "tests",
    },
    remote: {
      transport: "local",
      host: "",
      user: "",
      identity: "",
    },
    agents: {
      sanity: agent("sanity"),
      implementor: agent("implementor"),
      tester: agent("tester"),
      verifier: agent("verifier"),
    },
  };
}

export function configToToml(config: Config): string {
  const table: TomlTable = {
    port: config.port,
    base_branch: config.baseBranch,
    sandbox: config.sandbox,
    auto_approve_plans: config.autoApprovePlans,
    spec_rewrite: config.specRewrite,
    auto_merge_max_risk: config.autoMergeMaxRisk,
    max_auto_rounds: config.maxAutoRounds,
    test_timeout_ms: config.testTimeoutMs,
    fallback_runner: config.fallbackRunner,
    network: config.network,
    ollama_url: config.ollamaUrl,
    egress_hosts: config.egressHosts.join(","),
    ownership: {
      implementor_forbidden: config.ownership.implementorForbidden.join(","),
      tester_root: config.ownership.testerRoot,
    },
    remote: {
      transport: config.remote.transport,
      host: config.remote.host,
      user: config.remote.user,
      identity: config.remote.identity,
    },
    agents: {},
  };
  const agents = table.agents as TomlTable;
  for (const name of AGENT_NAMES) {
    const agent = config.agents[name];
    agents[name] = {
      model: agent.model,
      runner: agent.runner,
      prompt: agent.prompt,
    };
  }
  return (
    "# Specstar repository configuration.\n" +
    "# Agents default to a local Ollama model through OpenCode (ollama/qwen3:8b).\n" +
    "# Cloud alternative: specstar init --preset cloud-free (opencode/big-pickle, network = egress).\n" +
    "# If that binary is missing and [remote] is local, Specstar uses fallback_runner.\n" +
    "# Switch a role with: specstar agent set implementor --runner claude --model claude-sonnet-4-5\n" +
    "# Or Codex: specstar agent set implementor --runner codex --model gpt-5.4\n" +
    "# Example remote worker (leave transport = \"local\" until the host is real):\n" +
    "#   transport = \"ssh\"\n" +
    "#   host = \"builder.local\"\n" +
    "#   user = \"specstar\"\n" +
    "#   identity = \"~/.ssh/specstar_ed25519\"\n" +
    "# network = \"none\" runs agents with docker --network none.\n" +
    "# network = \"ollama\" is still docker --network none: only a unix socket to ollama_url is mounted.\n" +
    "#   ollama_url is read on this machine (or on the [remote] host over SSH).\n" +
    "# network = \"egress\" allows only egress_hosts through a CONNECT proxy on port 443.\n" +
    "#   egress_hosts = \"opencode.ai\"\n" +
    "# Docker is required. --unsafe-local is the dev/CI escape hatch; it is not a config key.\n" +
    "# auto_merge_max_risk = \"none\" keeps spec PRs manual.\n\n" +
    stringifyToml(table)
  );
}

export async function loadConfig(repo: string): Promise<Config> {
  let raw: string;
  try {
    raw = await readFile(configPath(repo), "utf8");
  } catch {
    throw new SpecstarError(
      "Specstar is not initialized here. Run `specstar init` first.",
      "not_initialized",
    );
  }
  const parsed = parseToml(raw);
  const base = defaultConfig();
  const config: Config = {
    port: numberField(parsed, "port", base.port),
    baseBranch: stringField(parsed, "base_branch", base.baseBranch),
    sandbox: enumField(parsed, "sandbox", SANDBOXES, base.sandbox),
    autoApprovePlans: boolField(parsed, "auto_approve_plans", base.autoApprovePlans),
    specRewrite: enumField(parsed, "spec_rewrite", REWRITES, base.specRewrite),
    autoMergeMaxRisk: enumField(parsed, "auto_merge_max_risk", RISKS, base.autoMergeMaxRisk),
    maxAutoRounds: numberField(parsed, "max_auto_rounds", base.maxAutoRounds),
    testTimeoutMs: numberField(parsed, "test_timeout_ms", base.testTimeoutMs),
    fallbackRunner: "scripted",
    network: enumField(parsed, "network", NETWORKS, base.network),
    ollamaUrl: stringField(parsed, "ollama_url", base.ollamaUrl),
    egressHosts: readEgressHosts(parsed, base),
    ownership: readOwnership(parsed, base),
    remote: readRemote(parsed, base),
    agents: { ...base.agents },
  };
  const agents = asTable(parsed.agents ?? {}, "agents");
  for (const name of AGENT_NAMES) {
    if (!agents[name]) continue;
    const table = asTable(agents[name], `agents.${name}`);
    const runner = asString(table.runner, `agents.${name}.runner`) as RunnerKind;
    if (!RUNNERS.has(runner)) {
      throw new SpecstarError(`unknown runner '${runner}' for ${name}`, "invalid_config");
    }
    config.agents[name] = {
      model: asString(table.model, `agents.${name}.model`),
      runner,
      prompt: asString(table.prompt, `agents.${name}.prompt`),
    };
  }
  return config;
}

export async function saveConfig(repo: string, config: Config): Promise<void> {
  await writeFile(configPath(repo), configToToml(config));
}

export function isAgentName(value: string): value is AgentName {
  return (AGENT_NAMES as readonly string[]).includes(value);
}

function readEgressHosts(parsed: TomlTable, base: Config): string[] {
  if (parsed.egress_hosts === undefined) return base.egressHosts;
  return asString(parsed.egress_hosts, "egress_hosts")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function readOwnership(parsed: TomlTable, base: Config): OwnershipConfig {
  if (!parsed.ownership) return base.ownership;
  const table = asTable(parsed.ownership, "ownership");
  const raw = table.implementor_forbidden === undefined ? base.ownership.implementorForbidden.join(",") : asString(table.implementor_forbidden, "ownership.implementor_forbidden");
  return {
    implementorForbidden: raw.split(",").map((item) => item.trim()).filter(Boolean),
    testerRoot: table.tester_root === undefined ? base.ownership.testerRoot : asString(table.tester_root, "ownership.tester_root"),
  };
}

function readRemote(parsed: TomlTable, base: Config): RemoteConfig {
  if (!parsed.remote) return base.remote;
  const table = asTable(parsed.remote, "remote");
  const transport = table.transport === undefined ? base.remote.transport : asString(table.transport, "remote.transport");
  if (transport !== "local" && transport !== "ssh") {
    throw new SpecstarError(`invalid remote.transport '${transport}'`, "invalid_config");
  }
  return {
    transport,
    host: table.host === undefined ? base.remote.host : asString(table.host, "remote.host"),
    user: table.user === undefined ? base.remote.user : asString(table.user, "remote.user"),
    identity: table.identity === undefined ? base.remote.identity : asString(table.identity, "remote.identity"),
  };
}

function stringField(table: TomlTable, key: string, fallback: string): string {
  if (table[key] === undefined) return fallback;
  return asString(table[key], key);
}

function numberField(table: TomlTable, key: string, fallback: number): number {
  if (table[key] === undefined) return fallback;
  return asNumber(table[key], key);
}

function boolField(table: TomlTable, key: string, fallback: boolean): boolean {
  if (table[key] === undefined) return fallback;
  return asBoolean(table[key], key);
}

function enumField<T extends string>(
  table: TomlTable,
  key: string,
  allowed: Set<T>,
  fallback: T,
): T {
  if (table[key] === undefined) return fallback;
  const value = asString(table[key], key) as T;
  if (!allowed.has(value)) {
    throw new SpecstarError(`invalid ${key} '${value}'`, "invalid_config");
  }
  return value;
}
