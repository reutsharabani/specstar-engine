import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { featureBody, git, remove, setConfig, SPECSTAR, specstar, tempDir, writeJson } from "./harness.mjs";

test("HTTP and SSE cover init-free feature lifecycle, approval, and prompt commits", async () => {
  const dir = await tempDir("api-");
  const scripts = await tempDir("api-scripts-");
  let child;
  try {
    assert.equal((await specstar(["init", "--no-sample", "--repo", dir])).code, 0);
    await setConfig(dir, [
      ['sandbox = "auto"', 'sandbox = "local"'],
    ]);
    await writeJson(join(scripts, "0001", "r1", "execute-implementor.json"), {
      ok: true,
      summary: "marker",
      files: [{ path: "src/marker.txt", contents: "api\n" }],
    });
    await writeJson(join(scripts, "0001", "r1", "execute-tester.json"), {
      ok: true,
      summary: "suite",
      files: [
        {
          path: "tests/cases/0001-marker.mjs",
          contents:
            "// @feature: 0001\nimport { readFileSync } from 'node:fs';\nimport assert from 'node:assert/strict';\nassert.equal(readFileSync('src/marker.txt','utf8'), 'api\\n');\n",
        },
        {
          path: "tests/manifest.json",
          contents: JSON.stringify({
            version: 1,
            runtime: "node",
            cases: [{ id: "0001-marker", feature: "0001", run: "node tests/cases/0001-marker.mjs" }],
          }),
        },
      ],
    });
    const bodyFile = join(scripts, "body.md");
    await writeFile(
      bodyFile,
      featureBody({
        title: "API marker",
        criteria: ["`src/marker.txt` contains `api`."],
        contract: ["Command `node tests/cases/0001-marker.mjs` exits 0."],
        anchors: ["file:src/marker.txt"],
      }),
    );
    const body = await (await import("node:fs/promises")).readFile(bodyFile, "utf8");

    child = spawn(process.execPath, [SPECSTAR, "serve", "--port", "0", "--unsafe-local", "--repo", dir], {
      cwd: dir,
      env: { ...process.env, SPECSTAR_SCRIPTED_DIR: scripts },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let served = "";
    const url = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`daemon did not start: ${served}`)), 8000);
      child.stdout.on("data", (chunk) => {
        served += chunk.toString();
        const match = served.match(/http:\/\/127\.0\.0\.1:\d+/);
        if (match) {
          clearTimeout(timer);
          resolve(match[0]);
        }
      });
      child.on("exit", (code) => reject(new Error(`daemon exited ${code}: ${served}`)));
    });

    const health = await fetch(`${url}/api/health`);
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { ok: true, service: "specstar", milestone: 1 });

    const events = [];
    const stream = await fetch(`${url}/api/events`);
    assert.equal(stream.headers.get("content-type"), "text/event-stream");
    const reader = stream.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    const waitFor = async (predicate) => {
      const deadline = Date.now() + 20000;
      while (Date.now() < deadline) {
        if (events.some(predicate)) return;
        const next = await reader.read();
        if (next.done) break;
        buffer += decoder.decode(next.value, { stream: true });
        const parts = buffer.split("\n\n");
        buffer = parts.pop() ?? "";
        for (const part of parts) {
          if (!part.trim() || part.startsWith(":")) continue;
          const event = { event: "message", data: "" };
          for (const line of part.split("\n")) {
            if (line.startsWith("event:")) event.event = line.slice(6).trim();
            else if (line.startsWith("data:")) event.data += line.slice(5).trim();
          }
          events.push(event);
        }
      }
      throw new Error(`timed out waiting for SSE. saw ${events.map((event) => event.event).join(",")}`);
    };

    const created = await fetch(`${url}/api/features`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ slug: "api-marker", title: "API marker", body, start: true }),
    });
    assert.equal(created.status, 202);
    const createdBody = await created.json();
    assert.equal(createdBody.feature.id, "0001");
    await waitFor((event) => event.event === "run.waiting" || event.event === "run.phase");
    assert.ok(events.some((event) => event.event === "ready" || event.event === "run.phase" || event.event === "run.started"));

    let run = createdBody.run;
    for (let attempt = 0; attempt < 40 && run.status === "running"; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      const polled = await fetch(`${url}/api/runs/${run.id}`);
      run = (await polled.json()).run;
    }
    assert.equal(run.status, "waiting");
    assert.equal(run.stage, "need_approval");

    const approved = await fetch(`${url}/api/runs/${run.id}/approve`, { method: "POST" });
    assert.equal(approved.status, 200);
    const approvedBody = await approved.json();
    assert.equal(approvedBody.run.status, "landed", JSON.stringify(approvedBody.run.error));
    assert.match((await git(dir, ["log", "-1", "--format=%B"])).stdout, /Feature: 0001/);
    assert.match((await git(dir, ["log", "-1", "--format=%B"])).stdout, /Verifier-Result: pass/);

    const prompt = await fetch(`${url}/api/agents/implementor/prompt`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: "API edited implementor prompt.\n" }),
    });
    assert.equal(prompt.status, 200);
    const promptBody = await prompt.json();
    const names = (await git(dir, ["show", "--name-only", "--pretty=format:", promptBody.commit])).stdout
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    assert.deepEqual(names, [".specstar/prompts/implementor.md"]);

    const status = await fetch(`${url}/api/status`);
    const statusBody = await status.json();
    assert.equal(statusBody.latest.status, "landed");

    reader.cancel();
    const shutdown = await fetch(`${url}/api/shutdown`, { method: "POST" });
    assert.equal(shutdown.status, 200);
    await new Promise((resolve) => child.on("exit", resolve));
    child = undefined;
  } finally {
    if (child) child.kill("SIGKILL");
    await remove(dir);
    await remove(scripts);
  }
});
