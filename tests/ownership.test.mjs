import assert from "node:assert/strict";
import { access, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { featureBody, git, jsonBlock, remove, setConfig, specstar, tempDir, writeJson } from "./harness.mjs";

const body = featureBody({
  title: "Ownership fixture",
  criteria: ["The application tree changes and the blackbox command exits 0."],
  contract: ["Command `node tests/cases/0001-ok.mjs` exits 0."],
  anchors: ["file:src/ok.txt"],
});

async function prepare(dir) {
  const init = await specstar(["init", "--no-sample", "--repo", dir, "--json"]);
  assert.equal(init.code, 0, init.stderr);
  await setConfig(dir, [["auto_approve_plans = false", "auto_approve_plans = true"]]);
}

test("implementor commits outside the app tree are rejected and not fetched", async () => {
  const dir = await tempDir("own-impl-");
  const scripts = await tempDir("own-impl-scripts-");
  try {
    await prepare(dir);
    const forbidden = "OWNERSHIP_FORBIDDEN_IMPL\n";
    await writeJson(join(scripts, "0001", "r1", "execute-implementor.json"), {
      ok: true,
      summary: "illegal tests edit",
      files: [
        { path: "src/ok.txt", contents: "ok\n" },
        { path: "tests/pwn.mjs", contents: forbidden },
      ],
    });
    await writeJson(join(scripts, "0001", "r1", "execute-tester.json"), {
      ok: true,
      summary: "legal test",
      files: [
        {
          path: "tests/cases/0001-ok.mjs",
          contents: "// @feature: 0001\nimport assert from 'node:assert/strict';\nassert.equal(1, 1);\n",
        },
        {
          path: "tests/manifest.json",
          contents: JSON.stringify({
            version: 1,
            runtime: "node",
            cases: [{ id: "0001-ok", feature: "0001", run: "node tests/cases/0001-ok.mjs" }],
          }),
        },
      ],
    });
    const bodyFile = join(scripts, "body.md");
    await writeFile(bodyFile, body);
    const result = await specstar(
      ["feature", "new", "ownership", "--body-file", bodyFile, "--repo", dir, "--json"],
      { cwd: dir, env: { SPECSTAR_SCRIPTED_DIR: scripts } },
    );
    assert.equal(result.code, 1, result.stdout);
    const payload = jsonBlock(result.stdout);
    assert.equal(payload.run.error.code, "ownership_rejected");
    assert.ok(payload.run.error.paths.includes("tests/pwn.mjs"));
    assert.match(payload.run.error.message, /not fetched/);
    const workspace = payload.run.clones.find((clone) => clone.agent === "implementor" && clone.phase === "execute");
    assert.ok(workspace);
    await assert.rejects(() => access(join(workspace.path, ".git")));
    assert.match(await readFile(join(workspace.path, "tests/pwn.mjs"), "utf8"), /OWNERSHIP_FORBIDDEN_IMPL/);
    const hunted = await git(dir, ["log", "--all", "-S", "OWNERSHIP_FORBIDDEN_IMPL", "--oneline"]);
    assert.equal(hunted.stdout.trim(), "");
    assert.equal((await git(dir, ["cat-file", "-e", "HEAD:tests/pwn.mjs"])).code === 0, false);
  } finally {
    await remove(dir);
    await remove(scripts);
  }
});

test("tester commits outside tests/ are rejected and not fetched", async () => {
  const dir = await tempDir("own-test-");
  const scripts = await tempDir("own-test-scripts-");
  try {
    await prepare(dir);
    await writeJson(join(scripts, "0001", "r1", "execute-implementor.json"), {
      ok: true,
      summary: "app file",
      files: [{ path: "src/ok.txt", contents: "ok\n" }],
    });
    await writeJson(join(scripts, "0001", "r1", "execute-tester.json"), {
      ok: true,
      summary: "illegal app edit",
      files: [
        { path: "src/pwn.txt", contents: "OWNERSHIP_FORBIDDEN_TESTER\n" },
        {
          path: "tests/cases/0001-ok.mjs",
          contents: "// @feature: 0001\nimport assert from 'node:assert/strict';\nassert.equal(1, 1);\n",
        },
      ],
    });
    const bodyFile = join(scripts, "body.md");
    await writeFile(bodyFile, body);
    const result = await specstar(
      ["feature", "new", "ownership", "--body-file", bodyFile, "--repo", dir, "--json"],
      { cwd: dir, env: { SPECSTAR_SCRIPTED_DIR: scripts } },
    );
    assert.equal(result.code, 1);
    const payload = jsonBlock(result.stdout);
    assert.equal(payload.run.error.code, "ownership_rejected");
    assert.ok(payload.run.error.paths.includes("src/pwn.txt"));
    const hunted = await git(dir, ["log", "--all", "-S", "OWNERSHIP_FORBIDDEN_TESTER", "--oneline"]);
    assert.equal(hunted.stdout.trim(), "");
  } finally {
    await remove(dir);
    await remove(scripts);
  }
});

test("tester cannot rewrite a blackbox case it does not supersede", async () => {
  const dir = await tempDir("own-super-");
  const scripts = await tempDir("own-super-scripts-");
  try {
    await git(dir, ["init", "-b", "main"]);
    await writeFile(join(dir, "README.md"), "fixture\n");
    const { mkdir } = await import("node:fs/promises");
    await mkdir(join(dir, "tests", "cases"), { recursive: true });
    await writeFile(join(dir, "tests", "cases", "0009-keep.mjs"), "// @feature: 0009\nexport const kept = true;\n");
    await git(dir, ["add", "."]);
    await git(dir, ["commit", "-m", "historical case"]);
    await prepare(dir);
    await writeJson(join(scripts, "0001", "r1", "execute-implementor.json"), {
      ok: true,
      summary: "app file",
      files: [{ path: "src/ok.txt", contents: "ok\n" }],
    });
    await writeJson(join(scripts, "0001", "r1", "execute-tester.json"), {
      ok: true,
      summary: "rewrite foreign case",
      files: [
        {
          path: "tests/cases/0009-keep.mjs",
          contents: "// @feature: 0009\nexport const kept = false;\n",
        },
        {
          path: "tests/manifest.json",
          contents: JSON.stringify({
            version: 1,
            runtime: "node",
            cases: [{ id: "0001-ok", feature: "0001", run: "node -e 'process.exit(0)'" }],
          }),
        },
      ],
    });
    const bodyFile = join(scripts, "body.md");
    await writeFile(bodyFile, body);
    const result = await specstar(
      ["feature", "new", "ownership", "--body-file", bodyFile, "--repo", dir, "--json"],
      { cwd: dir, env: { SPECSTAR_SCRIPTED_DIR: scripts } },
    );
    assert.equal(result.code, 1, result.stdout);
    const payload = jsonBlock(result.stdout);
    assert.equal(payload.run.error.code, "ownership_rejected");
    assert.match(payload.run.error.message, /0009/);
    assert.match(payload.run.error.message, /does not supersede/);
    const still = await git(dir, ["show", "HEAD:tests/cases/0009-keep.mjs"]);
    assert.match(still.stdout, /kept = true/);
  } finally {
    await remove(dir);
    await remove(scripts);
  }
});
