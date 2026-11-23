import { execFileSync } from "node:child_process";
import { loadConfig } from "./config.js";

export async function renderAbout(repo: string): Promise<string> {
  const lines = ["Specstar", "Milestone: 1"];
  try {
    const config = await loadConfig(repo);
    lines.push(`Base branch: ${config.baseBranch}`);
    lines.push(`Sandbox: ${config.sandbox}`);
    lines.push("Agents:");
    for (const name of ["sanity", "implementor", "tester", "verifier"] as const) {
      const agent = config.agents[name];
      lines.push(`  ${name}: ${agent.runner} (${agent.model})`);
    }
  } catch {
    lines.push("Base branch: main");
    lines.push("Sandbox: auto");
    lines.push("Agents:");
    lines.push("  (not initialized)");
  }
  let prompts = "none";
  try {
    const sha = execFileSync("git", ["log", "-1", "--format=%H", "--", ".specstar/prompts"], {
      cwd: repo,
      encoding: "utf8",
    }).trim();
    if (sha) prompts = sha;
  } catch {
    prompts = "none";
  }
  lines.push(`Prompts-Commit: ${prompts}`);
  return lines.join("\n");
}
