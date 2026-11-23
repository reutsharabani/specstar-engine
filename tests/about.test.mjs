// @feature: 0005
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const result = spawnSync(process.execPath, [join(root, "dist", "cli.js"), "about"], {
  cwd: root,
  encoding: "utf8",
});
if (result.status !== 0) {
  process.stderr.write(result.stderr || "");
  process.stderr.write(result.stdout || "");
  process.exit(result.status || 1);
}
if (!result.stdout.includes("Milestone: 1")) {
  process.stderr.write(result.stdout);
  process.exit(1);
}
if (!/Prompts-Commit: [0-9a-f]{40}/.test(result.stdout)) {
  process.stderr.write(result.stdout);
  process.exit(1);
}
