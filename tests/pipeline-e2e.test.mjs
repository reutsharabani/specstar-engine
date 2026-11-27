import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { featureBody, git, jsonBlock, remove, setConfig, specstar, tempDir, writeJson } from "./harness.mjs";

const counter = (delta) => `import { pathToFileURL } from "node:url";
export function increment(n) {
  return Number(n) + ${delta};
}
const invoked = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invoked) process.stdout.write(String(increment(process.argv[2] ?? "0")));
`;

const counterTest = (feature, expected) => `// @feature: ${feature}
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { increment } from "../../src/counter.mjs";
assert.equal(increment(0), ${expected === 42 ? 1 : 2});
assert.equal(increment(41), ${expected});
const cli = spawnSync(process.execPath, ["src/counter.mjs", "41"], { encoding: "utf8" });
assert.equal(cli.status, 0);
assert.equal(cli.stdout, "${expected}");
`;

const greet = `import { pathToFileURL } from "node:url";
export function greet(name) {
  return \`hello \${name}\`;
}
const invoked = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invoked) process.stdout.write(greet(process.argv[2] ?? "world"));
`;

const greetTest = (expected) => `#!/bin/sh
# @feature: 0002
set -eu
out=$(node src/greet.mjs Ada)
test "$out" = "${expected}"
`;

function manifest(cases) {
  return JSON.stringify({ version: 1, runtime: "mixed", cases }, null, 2) + "\n";
}

const case1 = { id: "0001-counter", feature: "0001", run: "node tests/cases/0001-counter.mjs" };
const case2 = { id: "0002-greet", feature: "0002", run: "sh tests/cases/0002-greet.sh" };
const case3 = { id: "0003-step", feature: "0003", run: "node tests/cases/0003-step.mjs" };

test("sanity rejects a feature without an observable contract", async () => {
  const dir = await tempDir("sanity-");
  try {
    assert.equal((await specstar(["init", "--no-sample", "--repo", dir])).code, 0);
    await setConfig(dir, [["auto_approve_plans = false", "auto_approve_plans = true"]]);
    const bodyFile = join(dir + "-body.md");
    await writeFile(
      bodyFile,
      featureBody({
        title: "Vague delight",
        criteria: ["The product should feel polished and delightful to everyone."],
        contract: ["Users feel delighted by the overall experience of the product."],
        anchors: ["vibe:delight"],
      }).replace("## Observable runtime contract", "## Notes\n\n## Observable runtime contract"),
    );
    // The replacement above still leaves a contract section. Rewrite a truly non-observable one.
    await writeFile(
      bodyFile,
      `---
title: "Vague delight"
---

# Vague delight

## Success criteria

- The product should feel polished and delightful to everyone who tries it.

## Observable runtime contract

- Users feel delighted by the overall experience of the product.
`,
    );
    const result = await specstar(["feature", "new", "vague", "--body-file", bodyFile, "--repo", dir, "--json"], {
      cwd: dir,
    });
    assert.equal(result.code, 1);
    const run = jsonBlock(result.stdout).run;
    assert.equal(run.status, "failed");
    assert.equal(run.error.code, "sanity_failed");
    assert.match(run.error.message, /observable/i);
  } finally {
    await remove(dir);
    await remove(dir + "-body.md");
  }
});

test("three sequential features land, including a spec-PR loopback and a supersede", async () => {
  const dir = await tempDir("e2e-");
  const scripts = await tempDir("e2e-scripts-");
  try {
    assert.equal((await specstar(["init", "--no-sample", "--repo", dir, "--json"])).code, 0);
    await setConfig(dir, [
      ['auto_merge_max_risk = "none"', 'auto_merge_max_risk = "low"'],
      ['sandbox = "auto"', 'sandbox = "local"'],
    ]);

    await writeJson(join(scripts, "0001", "r1", "execute-implementor.json"), {
      ok: true,
      summary: "counter increments by one",
      files: [{ path: "src/counter.mjs", contents: counter(1) }],
    });
    await writeJson(join(scripts, "0001", "r1", "execute-tester.json"), {
      ok: true,
      summary: "node blackbox case",
      files: [
        { path: "tests/cases/0001-counter.mjs", contents: counterTest("0001", 42) },
        { path: "tests/manifest.json", contents: manifest([case1]) },
      ],
    });

    await writeJson(join(scripts, "0002", "r1", "plan-implementor.json"), {
      ok: true,
      summary: "plan hello",
      anchors: ["fn:greet", "out:hello"],
    });
    await writeJson(join(scripts, "0002", "r1", "plan-tester.json"), {
      ok: true,
      summary: "plan hi",
      anchors: ["fn:greet", "out:hi"],
    });
    await writeJson(join(scripts, "0002", "r1", "execute-implementor.json"), {
      ok: true,
      summary: "greet says hello",
      files: [{ path: "src/greet.mjs", contents: greet }],
    });
    await writeJson(join(scripts, "0002", "r1", "execute-tester.json"), {
      ok: true,
      summary: "expect hi",
      files: [
        { path: "tests/cases/0002-greet.sh", contents: greetTest("hi Ada") },
        { path: "tests/manifest.json", contents: manifest([case1, case2]) },
      ],
    });
    await writeJson(join(scripts, "0002", "r1", "verify-verifier.json"), {
      ok: false,
      summary: "tester read the greeting as hi; the contract only said a greeting",
      risk: "low",
      specSuggestion: `---
id: "0002"
slug: "greet"
title: "Greet by name"
supersedes: []
revision: 2
---

# Greet by name

## Success criteria

- \`greet("Ada")\` returns exactly \`hello Ada\`.
- \`node src/greet.mjs Ada\` prints \`hello Ada\` and exits 0.

## Observable runtime contract

- Command \`node src/greet.mjs Ada\` prints \`hello Ada\` and exits 0.
- Blackbox case \`0002-greet\` exits 0.
- Historical case \`0001-counter\` still exits 0.

## Anchors

- fn:greet
- out:hello
`,
    });
    await writeJson(join(scripts, "0002", "r2", "execute-implementor.json"), {
      ok: true,
      summary: "hello stays",
      files: [{ path: "src/greet.mjs", contents: greet }],
    });
    await writeJson(join(scripts, "0002", "r2", "execute-tester.json"), {
      ok: true,
      summary: "expect hello",
      files: [
        { path: "tests/cases/0002-greet.sh", contents: greetTest("hello Ada") },
        { path: "tests/manifest.json", contents: manifest([case1, case2]) },
      ],
    });

    await writeJson(join(scripts, "0003", "r1", "execute-implementor.json"), {
      ok: true,
      summary: "increment by two",
      files: [{ path: "src/counter.mjs", contents: counter(2) }],
    });
    await writeJson(join(scripts, "0003", "r1", "execute-tester.json"), {
      ok: true,
      summary: "update superseded counter case and add a shell of the new step",
      files: [
        { path: "tests/cases/0001-counter.mjs", contents: counterTest("0001", 43) },
        {
          path: "tests/cases/0003-step.mjs",
          contents: `// @feature: 0003
import assert from "node:assert/strict";
import { increment } from "../../src/counter.mjs";
assert.equal(increment(10), 12);
`,
        },
        { path: "tests/manifest.json", contents: manifest([case1, case2, case3]) },
      ],
    });

    const env = { SPECSTAR_SCRIPTED_DIR: scripts };

    const firstBody = join(scripts, "0001.md");
    await writeFile(
      firstBody,
      featureBody({
        title: "Integer counter",
        criteria: ["`increment(n)` returns `n + 1`.", "`node src/counter.mjs 41` prints `42`."],
        contract: ["Command `node src/counter.mjs 41` prints `42` and exits 0."],
        anchors: ["fn:increment", "cmd:node src/counter.mjs"],
      }),
    );
    const first = jsonBlock(
      (
        await specstar(["feature", "new", "counter", "--body-file", firstBody, "--repo", dir, "--json"], {
          cwd: dir,
          env,
        })
      ).stdout,
    );
    assert.equal(first.run.status, "waiting");
    assert.equal(first.run.anchorMismatch.match, true);
    const firstLanded = await specstar(["approve", first.run.id, "--repo", dir, "--json"], { cwd: dir, env });
    assert.equal(firstLanded.code, 0, firstLanded.stderr + firstLanded.stdout);
    assert.equal(jsonBlock(firstLanded.stdout).status, "landed");

    const secondBody = join(scripts, "0002.md");
    await writeFile(
      secondBody,
      featureBody({
        title: "Greet by name",
        criteria: ["Calling greet with a name returns a short greeting that includes that name."],
        contract: ["Command `node src/greet.mjs Ada` prints a greeting and exits 0."],
        anchors: ["fn:greet"],
      }),
    );
    const secondStart = await specstar(
      ["feature", "new", "greet", "--body-file", secondBody, "--repo", dir, "--json"],
      { cwd: dir, env },
    );
    assert.equal(secondStart.code, 0, secondStart.stderr);
    const second = jsonBlock(secondStart.stdout);
    assert.equal(second.run.status, "waiting");
    assert.equal(second.run.anchorMismatch.match, false);
    assert.deepEqual(second.run.anchorMismatch.onlyImplementor, ["out:hello"]);
    assert.deepEqual(second.run.anchorMismatch.onlyTester, ["out:hi"]);
    const before = (await git(dir, ["rev-parse", "refs/specstar/feat/0002"])).stdout.trim();

    const loop = await specstar(["approve", second.run.id, "--repo", dir, "--json"], { cwd: dir, env });
    assert.equal(loop.code, 0, loop.stderr + loop.stdout);
    const looped = jsonBlock(loop.stdout);
    assert.equal(looped.status, "waiting");
    assert.equal(looped.round, 2);
    assert.equal(looped.anchorMismatch.match, true);
    const spec = looped.specPrs[0];
    assert.equal(spec.risk, "low");
    assert.equal(spec.state, "merged");
    assert.equal(spec.target, "refs/specstar/feat/0002");
    assert.equal(spec.head, "refs/specstar/suggest/0002/1");
    assert.equal((await git(dir, ["rev-parse", `${spec.head}^`])).stdout.trim(), before);
    assert.equal(
      (await git(dir, ["rev-parse", spec.target])).stdout.trim(),
      (await git(dir, ["rev-parse", spec.head])).stdout.trim(),
    );
    const changed = (await git(dir, ["diff-tree", "--no-commit-id", "--name-only", "-r", spec.headSha])).stdout
      .trim()
      .split("\n");
    assert.deepEqual(changed, ["features/0002-greet.md"]);

    const secondLanded = await specstar(["approve", second.run.id, "--repo", dir, "--json"], { cwd: dir, env });
    assert.equal(secondLanded.code, 0, secondLanded.stderr + secondLanded.stdout);
    const greetRun = jsonBlock(secondLanded.stdout);
    assert.equal(greetRun.status, "landed");
    assert.equal(greetRun.revision, 2);
    const greetTrailers = (await git(dir, ["log", "-1", "--format=%B"])).stdout;
    assert.match(greetTrailers, /Feature: 0002/);
    assert.match(greetTrailers, /Feature-Revision: 2/);
    assert.match(greetTrailers, /Verifier-Result: pass/);
    assert.match(greetTrailers, /Prompts-Commit: [0-9a-f]{40}/);

    const thirdBody = join(scripts, "0003.md");
    await writeFile(
      thirdBody,
      featureBody({
        title: "Count by two",
        criteria: ["`increment(n)` now returns `n + 2`, replacing feature 0001.", "Feature 0002 greetings stay `hello <name>`."],
        contract: ["Command `node src/counter.mjs 41` prints `43` and exits 0.", "Command `node src/greet.mjs Ada` still prints `hello Ada`."],
        anchors: ["fn:increment", "out:plus-two"],
      }),
    );
    const thirdStart = await specstar(
      ["feature", "new", "count-by-two", "--supersedes", "0001", "--body-file", thirdBody, "--repo", dir, "--json"],
      { cwd: dir, env },
    );
    assert.equal(thirdStart.code, 0, thirdStart.stderr);
    const third = jsonBlock(thirdStart.stdout);
    assert.equal(third.feature.supersedes[0], "0001");
    assert.equal(third.run.anchorMismatch.match, true);
    const thirdLanded = await specstar(["approve", third.run.id, "--repo", dir, "--json"], { cwd: dir, env });
    assert.equal(thirdLanded.code, 0, thirdLanded.stderr + thirdLanded.stdout);
    const stepped = jsonBlock(thirdLanded.stdout);
    assert.equal(stepped.status, "landed");
    const suite = stepped.testRuns.at(-1);
    assert.equal(suite.ok, true);
    assert.match(suite.output, /PASS 0001-counter/);
    assert.match(suite.output, /PASS 0002-greet/);
    assert.match(suite.output, /PASS 0003-step/);

    const implFiles = (await git(dir, ["diff", "--name-only", `${stepped.implRef}^`, stepped.implRef])).stdout;
    assert.doesNotMatch(implFiles, /(^|\n)tests\//);
    const testFiles = (await git(dir, ["diff", "--name-only", `${stepped.testRef}^`, stepped.testRef])).stdout;
    assert.match(testFiles, /tests\/cases\/0001-counter\.mjs/);
    assert.match(testFiles, /tests\/cases\/0003-step\.mjs/);
    assert.doesNotMatch(testFiles, /(^|\n)src\//);

    const replay = await specstar(["status", stepped.id, "--repo", dir, "--json"]);
    assert.equal(jsonBlock(replay.stdout).status, "landed");
    const history = (await git(dir, ["log", "--format=%B", "--grep", "Verifier-Result: pass"])).stdout;
    assert.equal(history.split("Verifier-Result: pass").length - 1, 3);
    const counterNow = await git(dir, ["show", "HEAD:src/counter.mjs"]);
    assert.match(counterNow.stdout, /Number\(n\) \+ 2/);
    const greetNow = await git(dir, ["show", "HEAD:tests/cases/0002-greet.sh"]);
    assert.match(greetNow.stdout, /hello Ada/);
  } finally {
    await remove(dir);
    await remove(scripts);
  }
});
