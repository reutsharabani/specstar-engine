import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import {
  featureBody,
  git,
  initRepoWithDecoy,
  jsonBlock,
  remove,
  setConfig,
  specstar,
  tempDir,
  writeJson,
} from "./harness.mjs";

test("blind clones use --no-local --single-branch, drop origin, and omit sibling objects", async () => {
  const dir = await tempDir("blind-");
  const scripts = await tempDir("blind-scripts-");
  try {
    const decoy = await initRepoWithDecoy(dir);
    const init = await specstar(["init", "--repo", dir, "--json"]);
    assert.equal(init.code, 0, init.stderr);
    await setConfig(dir, [["auto_approve_plans = false", "auto_approve_plans = true"]]);

    await writeJson(join(scripts, "0001", "r1", "execute-implementor.json"), {
      ok: true,
      summary: "write marker",
      files: [{ path: "src/marker.txt", contents: "visible-on-main\n" }],
    });
    await writeJson(join(scripts, "0001", "r1", "execute-tester.json"), {
      ok: true,
      summary: "write suite",
      files: [
        {
          path: "tests/cases/0001-marker.mjs",
          contents: `// @feature: 0001
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
assert.equal(readFileSync("src/marker.txt", "utf8"), "visible-on-main\\n");
`,
        },
        {
          path: "tests/manifest.json",
          contents: JSON.stringify(
            {
              version: 1,
              runtime: "node",
              cases: [{ id: "0001-marker", feature: "0001", run: "node tests/cases/0001-marker.mjs" }],
            },
            null,
            2,
          ) + "\n",
        },
      ],
    });

    const body = featureBody({
      title: "Marker file",
      criteria: ["`src/marker.txt` contains the exact bytes `visible-on-main`."],
      contract: ["Command `node tests/cases/0001-marker.mjs` exits 0."],
      anchors: ["file:src/marker.txt"],
    });
    const bodyFile = join(scripts, "0001.md");
    await writeFile(bodyFile, body);
    const started = await specstar(["feature", "new", "marker", "--title", "Marker file", "--body-file", bodyFile, "--repo", dir, "--json"], {
      cwd: dir,
      env: { SPECSTAR_SCRIPTED_DIR: scripts },
    });
    assert.equal(started.code, 0, started.stderr + started.stdout);
    const payload = jsonBlock(started.stdout);
    assert.equal(payload.run.status, "landed", JSON.stringify(payload.run.error));
    assert.ok(payload.run.clones.length >= 4, "sanity, both planners, both executors, and verifier");

    for (const clone of payload.run.clones) {
      assert.deepEqual(clone.cloneCommand.slice(0, 6), [
        "git",
        "clone",
        "--no-local",
        "--single-branch",
        "--branch",
        "main",
      ]);
      assert.deepEqual(clone.remotes, []);
      const remotes = await git(clone.path, ["remote"]);
      assert.equal(remotes.stdout.trim(), "");
      const refs = await git(clone.path, ["show-ref"]);
      assert.equal(refs.code, 0);
      assert.doesNotMatch(refs.stdout, /origin/);
      assert.doesNotMatch(refs.stdout, /decoy/);
      assert.doesNotMatch(refs.stdout, /sibling/);
      const commit = await git(clone.path, ["cat-file", "-t", decoy.commit]);
      assert.notEqual(commit.code, 0, `sibling commit leaked into ${clone.agent} ${clone.phase}`);
      const blob = await git(clone.path, ["cat-file", "-t", decoy.blob]);
      assert.notEqual(blob.code, 0, `sibling blob leaked into ${clone.agent} ${clone.phase}`);
      if (clone.agent !== "verifier") {
        const names = refs.stdout
          .trim()
          .split("\n")
          .map((line) => line.split(" ")[1]);
        assert.deepEqual(names, ["refs/heads/main"]);
      }
      assert.equal(clone.echoedPort, String(clone.sandboxPort));
    }

    const doctor = jsonBlock((await specstar(["sandbox", "doctor", "--json"])).stdout);
    if (!doctor.dockerAvailable) {
      assert.ok(
        payload.run.clones.some((clone) => (clone.fallbackReason ?? "").includes("Docker daemon unavailable")),
      );
      assert.ok(payload.run.clones.every((clone) => clone.sandboxMode === "local"));
    }
  } finally {
    await remove(dir);
    await remove(scripts);
  }
});
