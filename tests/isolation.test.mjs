import assert from "node:assert/strict";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { featureBody, jsonBlock, remove, specstar, tempDir } from "./harness.mjs";

test("missing Docker fails the run unless --unsafe-local is set", async () => {
  const dir = await tempDir("isolate-");
  const bin = await tempDir("isolate-bin-");
  const scripts = await tempDir("isolate-scripts-");
  try {
    await writeFile(join(bin, "docker"), "#!/bin/sh\nexit 1\n");
    await chmod(join(bin, "docker"), 0o755);
    const env = {
      PATH: `${bin}:${process.env.PATH}`,
      SPECSTAR_UNSAFE_LOCAL: "",
    };
    assert.equal((await specstar(["init", "--no-sample", "--repo", dir, "--json"], { env })).code, 0);
    const bodyFile = join(scripts, "body.md");
    await mkdir(scripts, { recursive: true });
    await writeFile(
      bodyFile,
      featureBody({
        title: "Needs a sandbox",
        criteria: ["The command exits 0."],
        contract: ["Command `true` exits 0."],
        anchors: ["cmd:true"],
      }),
    );
    const blocked = await specstar(
      ["feature", "new", "needs-sandbox", "--body-file", bodyFile, "--repo", dir, "--json"],
      { cwd: dir, env, dockerRequired: true },
    );
    assert.equal(blocked.code, 1, blocked.stdout);
    const failed = jsonBlock(blocked.stdout);
    assert.equal(failed.run.error.code, "docker_unavailable");
    assert.match(failed.run.error.message, /--unsafe-local/);
    assert.match(failed.run.error.message, /Docker is required/);
  } finally {
    await remove(dir);
    await remove(bin);
    await remove(scripts);
  }
});
