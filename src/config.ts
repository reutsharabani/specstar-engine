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
import { SpecstarError } from "./util.js";

export const AGENT_NAMES = ["sanity", "implementor", "tester", "verifier"] as const;
export type AgentName = (typeof AGENT_NAMES)[number];
export type RunnerKind = "scripted" | "claude" | "codex" | "opencode";
export type Risk = "low" | "medium" | "high";
export type MaxRisk = "none" | Risk;
export type SandboxMode = "auto" | "docker" | "local";

export interface AgentConfig {
  model: string;
  runner: RunnerKind;
  prompt: string;
}

export interface Config {
  port: number;
  baseBranch: string;
  sandbox: SandboxMode;
  autoApprovePlans: boolean;
  autoMergeMaxRisk: MaxRisk;
  maxAutoRounds: number;
  testTimeoutMs: number;
  agents: Record<AgentName, AgentConfig>;
}

const RUNNERS = new Set<RunnerKind>(["scripted", "claude", "codex", "opencode"]);
const RISKS = new Set<MaxRisk>(["none", "low", "medium", "high"]);
const SANDBOXES = new Set<SandboxMode>(["auto", "docker", "local"]);

export function configPath(repo: string): string {
  return join(repo, ".specstar", "config.toml");
}

export function defaultConfig(): Config {
  const agent = (name: AgentName): AgentConfig => ({
    model: "scripted-deterministic",
    runner: "scripted",
    prompt: `.specstar/prompts/${name}.md`,
  });
  return {
    port: 4310,
    baseBranch: "main",
    sandbox: "auto",
    autoApprovePlans: false,
    autoMergeMaxRisk: "none",
    maxAutoRounds: 3,
    testTimeoutMs: 600000,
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
    auto_merge_max_risk: config.autoMergeMaxRisk,
    max_auto_rounds: config.maxAutoRounds,
    test_timeout_ms: config.testTimeoutMs,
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
    "# Edit prompts with `specstar agent prompt` so each change is its own Git commit.\n" +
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
    autoMergeMaxRisk: enumField(parsed, "auto_merge_max_risk", RISKS, base.autoMergeMaxRisk),
    maxAutoRounds: numberField(parsed, "max_auto_rounds", base.maxAutoRounds),
    testTimeoutMs: numberField(parsed, "test_timeout_ms", base.testTimeoutMs),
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
