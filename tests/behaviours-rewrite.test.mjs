import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { featureBody, git, jsonBlock, remove, setConfig, specstar, tempDir, writeJson } from "./harness.mjs";

const counter = `process.stdout.write(String(Number(process.argv[2] ?? "0") + 1));\n`;
const caseSh = (feature, expected) => `#!/bin/sh\n# @feature: ${feature}\nset -eu\ntest "$(node src/counter.mjs 41)" = "${expected}"\n`;
const manifest = (cases) => JSON.stringify({ version: 1, runtime: "mixed", cases }, null, 2) + "\n";

const rawBody = featureBody({
  title: "Count by one",
  criteria: ["`node src/counter.mjs 41` prints `42`."],
  contract: ["Command `node src/counter.mjs 41` prints `42` and exits 0."],
  anchors: ["cmd:node src/counter.mjs", "out:42"],
});
const rewritten = `---
title: "Count by one"
---

# Count by one

## Intent

Add one to a number from the command line.

## Success criteria

- \`node src/counter.mjs 41\` prints \`42\`.

## Observable runtime contract

- Command \`node src/counter.mjs 41\` prints \`42\` and exits 0.

## Anchors

- cmd:node src/counter.mjs
- out:42
`;

test("rewrite keeps the raw spec aside, behaviours map anchors to cases, rejection and dismiss", async () => {
  const dir = await tempDir("behaviours-");
  const scripts = await tempDir("behaviours-scripts-");
  const env = { SPECSTAR_SCRIPTED_DIR: scripts };
  try {
    assert.equal((await specstar(["init", "--no-sample", "--repo", dir, "--json"])).code, 0);
    assert.match((await git(dir, ["show", "HEAD:.specstar/config.toml"])).stdout, /^spec_rewrite = "modify"$/m);
    await setConfig(dir, [
      ["auto_approve_plans = false", "auto_approve_plans = true"],
      ['sandbox = "auto"', 'sandbox = "local"'],
    ]);

    // Feature 1: sanity rewrites the spec (default mode is modify).
    await writeJson(join(scripts, "0001", "sanity.json"), { ok: true, summary: "clear", rewrittenSpec: rewritten });
    await writeJson(join(scripts, "0001", "execute-implementor.json"), {
      ok: true,
      files: [{ path: "src/counter.mjs", contents: counter }],
    });
    const case1 = { id: "0001-counter", feature: "0001", run: "sh tests/cases/0001-counter.sh", anchors: ["cmd:node src/counter.mjs", "out:42"] };
    await writeJson(join(scripts, "0001", "execute-tester.json"), {
      ok: true,
      files: [
        { path: "tests/cases/0001-counter.sh", contents: caseSh("0001", "42"), mode: "755" },
        { path: "tests/manifest.json", contents: manifest([case1]) },
      ],
    });
    const body1 = join(scripts, "0001.md");
    await writeFile(body1, rawBody);
    const first = await specstar(["feature", "new", "counter", "--body-file", body1, "--repo", dir, "--json"], { cwd: dir, env });
    assert.equal(first.code, 0, first.stderr + first.stdout);
    const run1 = jsonBlock(first.stdout).run;
    assert.equal(run1.status, "landed");
    assert.equal(run1.rewrite.rewritten, true, JSON.stringify(run1.rewrite));
    const onMain = (await git(dir, ["show", "HEAD:features/0001-counter.md"])).stdout;
    assert.match(onMain, /## Intent/);
    assert.equal((await git(dir, ["cat-file", "-e", "HEAD:features/raw/0001-counter.raw.md"])).code !== 0, true, "raw spec never lands on main");
    const raw = (await git(dir, ["show", "refs/specstar/raw/0001:features/raw/0001-counter.raw.md"])).stdout;
    assert.doesNotMatch(raw, /## Intent/);
    assert.match((await git(dir, ["log", "-1", "--format=%B"])).stdout, /Spec-Rewrite: modify/);
    const diff = await specstar(["spec", "diff", "0001", "--repo", dir]);
    assert.match(diff.stdout, /\+## Intent/);

    const behaviours = jsonBlock((await specstar(["behaviours", "--json", "--repo", dir])).stdout);
    const f1 = behaviours.features.find((item) => item.id === "0001");
    assert.deepEqual(f1.anchors.map((row) => row.status), ["pass", "pass"]);
    assert.equal(f1.anchors[0].cases[0].id, "0001-counter");
    assert.equal(f1.anchors[0].cases[0].via, "declared");
    assert.equal(f1.coverage, 1);

    // Feature 2: rewrite off wins over a scripted rewrite; the verifier rejects the merge.
    await writeJson(join(scripts, "0002", "sanity.json"), { ok: true, rewrittenSpec: rewritten });
    await writeJson(join(scripts, "0002", "execute-implementor.json"), {
      ok: true,
      files: [{ path: "src/other.mjs", contents: "export {};\n" }],
    });
    const case2 = { id: "0002-wrong", feature: "0002", run: "sh tests/cases/0002-wrong.sh", anchors: ["out:43"] };
    await writeJson(join(scripts, "0002", "execute-tester.json"), {
      ok: true,
      files: [
        { path: "tests/cases/0002-wrong.sh", contents: `#!/bin/sh\n# @feature: 0002\necho "expected: 43"\necho "got: 42"\nexit 1\n`, mode: "755" },
        { path: "tests/manifest.json", contents: manifest([case1, case2]) },
      ],
    });
    await writeJson(join(scripts, "0002", "verify.json"), {
      ok: false,
      summary: "the case contradicts feature 0001",
      risk: "high",
      specSuggestion: `---\nid: "0002"\nslug: "plus-two"\ntitle: "Plus two"\nsupersedes: []\nrevision: 2\n---\n\n# Plus two\n\n## Success criteria\n\n- \`node src/counter.mjs 41\` prints \`43\`, replacing 0001.\n\n## Observable runtime contract\n\n- Command \`node src/counter.mjs 41\` prints \`43\` and exits 0.\n\n## Anchors\n\n- out:43\n`,
    });
    const body2 = join(scripts, "0002.md");
    await writeFile(body2, featureBody({ title: "Plus two", criteria: ["`node src/counter.mjs 41` prints `43`."], contract: ["Command `node src/counter.mjs 41` prints `43` and exits 0."], anchors: ["out:43"] }));
    const second = await specstar(["feature", "new", "plus-two", "--rewrite", "off", "--body-file", body2, "--repo", dir, "--json"], { cwd: dir, env });
    assert.equal(second.code, 0, second.stderr + second.stdout);
    const run2 = jsonBlock(second.stdout).run;
    assert.equal(run2.status, "waiting");
    assert.equal(run2.stage, "need_spec_merge");
    assert.equal(run2.rewrite.rewritten, false);
    assert.equal((await git(dir, ["rev-parse", "--verify", "refs/specstar/raw/0002"])).code !== 0, true);
    assert.equal(run2.rejection.kind, "verify");
    assert.equal(run2.rejection.risk, "high");
    assert.equal(run2.rejection.failed[0].id, "0002-wrong");
    assert.match(run2.rejection.failed[0].line, /expected: 43 · got: 42/);
    const steps = (await specstar(["status", "--json", "--repo", dir])).stdout;
    assert.ok(steps.includes("0002-wrong"));
    const failing = jsonBlock((await specstar(["behaviours", "--json", "--repo", dir])).stdout).features.find((item) => item.id === "0002");
    assert.equal(failing.anchors[0].status, "fail");
    assert.equal(failing.anchors[0].cases[0].id, "0002-wrong");

    const dismissed = await specstar(["spec-pr", "reject", "0002", "--repo", dir, "--json"], { cwd: dir, env });
    assert.equal(dismissed.code, 0, dismissed.stderr + dismissed.stdout);
    const run2b = jsonBlock(dismissed.stdout).run;
    assert.equal(run2b.status, "failed");
    assert.equal(run2b.error.code, "spec_pr_rejected");
    assert.equal(run2b.specPrs[0].state, "rejected");
    assert.equal(run2b.rejection.dismissed, true);

    // Feature 3: the implementor touches tests/, an ownership rejection.
    await writeJson(join(scripts, "0003", "execute-implementor.json"), {
      ok: true,
      files: [{ path: "tests/cheat.sh", contents: "exit 0\n" }, { path: "src/x.mjs", contents: "export {};\n" }],
    });
    await writeJson(join(scripts, "0003", "execute-tester.json"), {
      ok: true,
      files: [{ path: "tests/manifest.json", contents: manifest([case1]) }],
    });
    const body3 = join(scripts, "0003.md");
    await writeFile(body3, featureBody({ title: "Cheat", criteria: ["`node src/x.mjs` prints nothing."], contract: ["Command `node src/x.mjs` exits 0."], anchors: ["cmd:x"] }));
    const third = await specstar(["feature", "new", "cheat", "--rewrite", "off", "--body-file", body3, "--repo", dir, "--json"], { cwd: dir, env });
    const run3 = jsonBlock(third.stdout).run;
    assert.equal(run3.status, "failed");
    assert.equal(run3.rejection.kind, "ownership");
    assert.deepEqual(run3.rejection.paths, ["tests/cheat.sh"]);
    assert.equal(run3.steps === undefined, true);
    const overview = await specstar(["ui", "--once", "--repo", dir], { env: { NO_COLOR: "1", COLUMNS: "90" } });
    assert.match(overview.stdout, /✗ Rejected/);
    assert.match(overview.stdout, /tests\/cheat\.sh/);
  } finally {
    await remove(dir);
    await remove(scripts);
  }
});
