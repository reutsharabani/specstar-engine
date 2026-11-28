import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { featureBody, git, remove, ROOT, SPECSTAR, specstar, tempDir } from "./harness.mjs";

test("terminal studio renders status, log, and a one-shot dashboard", async () => {
  const plain = { env: { NO_COLOR: "1", COLUMNS: "100", LINES: "40" } };
  const status = await specstar(["status", "--repo", ROOT], plain);
  assert.equal(status.code, 0, status.stderr);
  assert.match(status.stdout, /Pipeline|Sanity/);
  assert.match(status.stdout, /0005/);
  assert.match(status.stdout, /Sandbox|sandbox/);
  assert.doesNotMatch(status.stdout, /\u001b\[/);

  const log = await specstar(["log", "--repo", ROOT], plain);
  assert.equal(log.code, 0, log.stderr);
  assert.match(log.stdout, /0005/);
  assert.match(log.stdout, /pass/);
  assert.doesNotMatch(log.stdout, /\u001b\[/);
  for (const line of log.stdout.split("\n").filter(Boolean)) {
    assert.ok(line.length <= 100, line);
    assert.equal(line.includes("0005") && line.includes("0006"), false);
  }

  const once = await specstar(["ui", "--once", "--repo", ROOT], plain);
  assert.equal(once.code, 0, once.stderr);
  for (const label of ["Pipeline", "Implementor", "Tester", "Sandbox", "Features"]) {
    assert.match(once.stdout, new RegExp(label));
  }
  const rows = once.stdout.split("\n");
  assert.ok(rows.some((line) => line.includes("0005") && !line.includes("0006")));
  assert.ok(rows.some((line) => line.includes("0006") && !line.includes("0005")));
  for (const line of rows) assert.ok(line.length <= 100, line);

  const dashboard = await specstar(["dashboard", "--repo", ROOT], { env: { NO_COLOR: "1", COLUMNS: "48" } });
  assert.equal(dashboard.code, 0, dashboard.stderr);
  assert.match(dashboard.stdout, /Pipeline/);
  assert.doesNotMatch(dashboard.stdout, /\u001b\[/);
  for (const line of dashboard.stdout.split("\n")) assert.ok(line.length <= 48, line);
});

test("studio HTTP API and web assets serve the repository", async () => {
  const dir = await tempDir("studio-");
  let child;
  try {
    assert.equal((await specstar(["init", "--no-sample", "--repo", dir])).code, 0);
    await mkdir(join(dir, "features"), { recursive: true });
    await writeFile(
      join(dir, "features", "0001-marker.md"),
      featureBody({
        title: "Marker",
        criteria: ["The marker file is readable without opening the implementation."],
        contract: ["Command `node -e process.exit(0)` exits 0."],
        anchors: ["cmd:node"],
      }).replace("---\n", "---\nid: \"0001\"\nslug: \"marker\"\n"),
    );
    await git(dir, ["add", "features/0001-marker.md"]);
    await git(dir, ["commit", "-m", "specstar: land 0001 marker\n\nFeature: 0001\nFeature-Revision: 1\nPrompts-Commit: abcdef1\nSpecstar-Run: run_0001_r1_test\nImplementor-Model: scripted-deterministic\nTester-Model: scripted-deterministic\nVerifier-Result: pass\n"]);

    child = spawn(process.execPath, [SPECSTAR, "serve", "--port", "0", "--repo", dir], {
      cwd: dir,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let served = "";
    const url = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(served)), 8000);
      child.stdout.on("data", (chunk) => {
        served += chunk.toString();
        const match = served.match(/http:\/\/127\.0\.0\.1:\d+/);
        if (match) {
          clearTimeout(timer);
          resolve(match[0]);
        }
      });
    });

    const page = await fetch(`${url}/`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get("content-type") ?? "", /text\/html/);
    const html = await page.text();
    assert.match(html, /Specstar/);
    assert.match(html, /studio\.css/);
    assert.match(html, /Pipeline/);

    const css = await fetch(`${url}/studio.css`);
    assert.equal(css.status, 200);
    assert.match(await css.text(), /--brass/);
    const js = await fetch(`${url}/studio.js`);
    assert.equal(js.status, 200);
    const script = await js.text();
    assert.match(script, /EventSource/);
    assert.match(script, /Fill the counter example/);
    assert.match(script, /How to write a feature/);

    const help = await fetch(`${url}/help`);
    assert.equal(help.status, 200);
    assert.match(help.headers.get("content-type") ?? "", /text\/html/);
    const helpHtml = await help.text();
    assert.match(helpHtml, /How to write a feature/);
    assert.match(helpHtml, /What must be true/);
    assert.match(helpHtml, /Count by one/);
    assert.match(helpHtml, /example=counter/);

    const overview = await (await fetch(`${url}/api/overview`)).json();
    assert.equal(overview.features[0].id, "0001");
    assert.equal(overview.features[0].status, "landed");
    assert.equal(overview.features[0].landed.trailers.verifierResult, "pass");
    assert.equal(overview.features[0].landed.trailers.implementorModel, "scripted-deterministic");
    assert.ok(overview.sandbox.commands.scripted.includes("/work") || overview.sandbox.commands.scripted.join(" ").includes("/work"));
    assert.ok(overview.sandbox.blindness.some((line) => line.includes("no .git")));

    const features = await (await fetch(`${url}/api/features`)).json();
    assert.equal(features.features.length, 1);
    const diff = await (await fetch(`${url}/api/features/0001/diff`)).json();
    assert.match(diff.diff, /0001-marker\.md|features\/0001/);

    const vague = await (await fetch(`${url}/api/features/preview`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Vague", slug: "vague", criteria: ["nice"], contract: ["feel good"] }),
    })).json();
    assert.equal(vague.ok, false);
    const ready = await (await fetch(`${url}/api/features/assist`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Ready",
        slug: "ready",
        criteria: ["The command prints a stable marker an outsider can assert."],
        contract: ["Command `node -e process.exit(0)` exits 0."],
        anchors: ["cmd:node"],
      }),
    })).json();
    assert.equal(ready.ok, true, JSON.stringify(ready.reasons));

    const history = await (await fetch(`${url}/api/agents/sanity/history`)).json();
    assert.ok(Array.isArray(history.history));
    assert.ok(history.history.length >= 1);

    const shutdown = await fetch(`${url}/api/shutdown`, { method: "POST" });
    assert.equal(shutdown.status, 200);
    await new Promise((resolve) => child.on("exit", resolve));
    child = undefined;
  } finally {
    if (child) child.kill("SIGKILL");
    await remove(dir);
  }
});
