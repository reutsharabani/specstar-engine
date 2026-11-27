import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { git, jsonBlock, remove, setConfig, specstar, tempDir } from "./harness.mjs";

test("init scaffolds prompts, ownership, a free-model default, and a sample feature", async () => {
  const dir = await tempDir("init-defaults-");
  try {
    const init = await specstar(["init", "--repo", dir, "--json"]);
    assert.equal(init.code, 0, init.stderr);
    const config = await readFile(join(dir, ".specstar", "config.toml"), "utf8");
    assert.match(config, /model = "opencode\/big-pickle"/);
    assert.match(config, /runner = "opencode"/);
    assert.match(config, /fallback_runner = "scripted"/);
    assert.match(config, /implementor_forbidden = "tests,features,\.specstar"/);
    assert.match(config, /tester_root = "tests"/);
    assert.match(config, /transport = "local"/);
    assert.match(config, /host = ""/);
    assert.match(config, /network = "none"/);
    assert.match(config, /egress_hosts = ""/);
    for (const name of ["sanity", "implementor", "tester", "verifier"]) {
      const prompt = await readFile(join(dir, ".specstar", "prompts", `${name}.md`), "utf8");
      assert.match(prompt, new RegExp(name, "i"));
    }
    const sample = await readFile(join(dir, "features", "0001-hello-specstar.md"), "utf8");
    assert.match(sample, /Observable runtime contract/);
    assert.match(sample, /0001/);
    const names = (await git(dir, ["show", "--name-only", "--pretty=format:", "HEAD"])).stdout;
    assert.match(names, /features\/0001-hello-specstar\.md/);
    assert.match(names, /\.specstar\/prompts\/verifier\.md/);

    const opencode = await specstar(["runner", "argv", "--runner", "opencode", "--model", "opencode/big-pickle", "--json"]);
    const argv = jsonBlock(opencode.stdout);
    assert.equal(argv.command, "opencode");
    assert.ok(argv.args.includes("opencode/big-pickle"));

    const hasOpenCode = (await specstar(["runner", "argv", "--runner", "opencode", "--model", "x"])).code === 0;
    void hasOpenCode;
    const bin = await import("node:child_process").then(({ execFileSync }) => {
      try {
        execFileSync("sh", ["-c", "command -v opencode"], { stdio: "ignore" });
        return true;
      } catch {
        return false;
      }
    });
    if (bin) return;

    await setConfig(dir, [["auto_approve_plans = false", "auto_approve_plans = true"]]);
    const landed = await specstar(
      ["feature", "new", "second-hello", "--title", "Second hello", "--repo", dir, "--json"],
      { cwd: dir },
    );
    if (landed.code !== 0) {
      const body = jsonBlock(landed.stdout);
      assert.fail(body.run?.error?.message || landed.stderr);
    }
    const run = jsonBlock(landed.stdout).run;
    assert.equal(run.featureId, "0002");
    assert.equal(run.status, "landed", JSON.stringify(run.error));
    assert.match((await git(dir, ["log", "-1", "--format=%B"])).stdout, /Implementor-Model: scripted-deterministic/);
    assert.equal((await git(dir, ["show", "HEAD:src/0002-feature.txt"])).code, 0);
  } finally {
    await remove(dir);
  }
});
