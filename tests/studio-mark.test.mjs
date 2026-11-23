// @feature: 0006
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const mark = readFileSync(join(root, "src/studio-mark.ts"), "utf8");
if (!mark.includes('export const studioMark = "0006"')) {
  process.stderr.write(mark);
  process.exit(1);
}
const html = readFileSync(join(root, "web/index.html"), "utf8");
if (!html.includes("Pipeline") || !html.includes("Sandbox")) process.exit(1);
const ui = spawnSync(process.execPath, [join(root, "dist/cli.js"), "ui", "--once", "--repo", root], {
  cwd: root,
  encoding: "utf8",
  env: { ...process.env, NO_COLOR: "1" },
});
if (ui.status !== 0) {
  process.stderr.write(ui.stderr || "");
  process.exit(ui.status || 1);
}
if (!ui.stdout.includes("Pipeline") || !ui.stdout.includes("Sandbox")) {
  process.stderr.write(ui.stdout);
  process.exit(1);
}
