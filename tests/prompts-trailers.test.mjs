import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { featureBody, git, jsonBlock, remove, setConfig, specstar, tempDir, writeJson } from "./harness.mjs";

test("prompt edits are their own commits and land with Feature and Prompts-Commit trailers", async () => {
  const dir = await tempDir("prompts-");
  const scripts = await tempDir("prompts-scripts-");
  try {
    const init = await specstar(["init", "--no-sample", "--repo", dir, "--json"]);
    assert.equal(init.code, 0, init.stderr);
    const initCommit = jsonBlock(init.stdout).commit;
    const initFiles = (await git(dir, ["show", "--name-only", "--pretty=format:", initCommit])).stdout
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .sort();
    assert.deepEqual(initFiles, [
      ".gitignore",
      ".specstar/config.toml",
      ".specstar/prompts/implementor.md",
      ".specstar/prompts/sanity.md",
      ".specstar/prompts/tester.md",
      ".specstar/prompts/verifier.md",
    ]);
    const message = (await git(dir, ["log", "-1", "--format=%s", initCommit])).stdout.trim();
    assert.equal(message, "specstar: initialize prompts and config");

    const edited = await specstar(
      ["agent", "prompt", "tester", "--text", "Edited tester prompt for the trailer test.\n", "--repo", dir, "--json"],
      { cwd: dir },
    );
    assert.equal(edited.code, 0, edited.stderr);
    const promptCommit = jsonBlock(edited.stdout).commit;
    assert.notEqual(promptCommit, initCommit);
    const promptFiles = (await git(dir, ["show", "--name-only", "--pretty=format:", promptCommit])).stdout
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    assert.deepEqual(promptFiles, [".specstar/prompts/tester.md"]);
    const promptSubject = (await git(dir, ["log", "-1", "--format=%s", promptCommit])).stdout.trim();
    assert.equal(promptSubject, "specstar: update tester prompt");

    const configured = await specstar(
      ["agent", "set", "implementor", "--model", "trailer-model", "--runner", "scripted", "--repo", dir, "--json"],
      { cwd: dir },
    );
    assert.equal(configured.code, 0, configured.stderr);
    await setConfig(dir, [["auto_approve_plans = false", "auto_approve_plans = true"]]);

    await writeJson(join(scripts, "0001", "r1", "execute-implementor.json"), {
      ok: true,
      summary: "marker",
      files: [{ path: "src/marker.txt", contents: "landed\n" }],
    });
    await writeJson(join(scripts, "0001", "r1", "execute-tester.json"), {
      ok: true,
      summary: "suite",
      files: [
        {
          path: "tests/cases/0001-marker.mjs",
          contents:
            "// @feature: 0001\nimport { readFileSync } from 'node:fs';\nimport assert from 'node:assert/strict';\nassert.equal(readFileSync('src/marker.txt','utf8'), 'landed\\n');\n",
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
        title: "Land a marker",
        criteria: ["`src/marker.txt` contains `landed`."],
        contract: ["Command `node tests/cases/0001-marker.mjs` exits 0."],
        anchors: ["file:src/marker.txt"],
      }),
    );
    const landed = await specstar(
      ["feature", "new", "marker", "--body-file", bodyFile, "--repo", dir, "--json"],
      { cwd: dir, env: { SPECSTAR_SCRIPTED_DIR: scripts } },
    );
    assert.equal(landed.code, 0, landed.stderr + landed.stdout);
    const run = jsonBlock(landed.stdout).run;
    assert.equal(run.status, "landed");
    const trailers = (await git(dir, ["log", "-1", "--format=%B"])).stdout;
    assert.match(trailers, /^specstar: land 0001 /m);
    assert.match(trailers, /Feature: 0001/);
    assert.match(trailers, /Feature-Revision: 1/);
    assert.match(trailers, new RegExp(`Prompts-Commit: ${promptCommit}`));
    assert.match(trailers, new RegExp(`Specstar-Run: ${run.id}`));
    assert.match(trailers, /Implementor-Model: trailer-model/);
    assert.match(trailers, /Tester-Model: scripted-deterministic/);
    assert.match(trailers, /Verifier-Result: pass/);
    const shown = await git(dir, ["show", "HEAD:src/marker.txt"]);
    assert.equal(shown.stdout, "landed\n");
    const feature = await git(dir, ["show", "HEAD:features/0001-marker.md"]);
    assert.match(feature.stdout, /Observable runtime contract/);
  } finally {
    await remove(dir);
    await remove(scripts);
  }
});
