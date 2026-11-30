import assert from "node:assert/strict";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { featureBody, git, jsonBlock, remove, setConfig, specstar, tempDir, writeJson } from "./harness.mjs";

test("docker sandbox argv uses --network none and does not fall back silently", async () => {
  const doctorRun = await specstar(["sandbox", "doctor", "--json"]);
  assert.equal(doctorRun.code, 0, doctorRun.stderr);
  const doctor = jsonBlock(doctorRun.stdout);
  assert.match(doctor.dockerfileText, /FROM debian:bookworm-slim/);
  assert.match(doctor.dockerfileText, /WORKDIR \/work/);
  assert.match(doctor.dockerfileText, /SPECSTAR_SANDBOX_PORT/);
  assert.doesNotMatch(doctor.dockerfileText, /^COPY /m);
  assert.doesNotMatch(doctor.dockerfileText, /docker\.sock/);

  for (const key of ["scripted", "claude", "codex", "opencode"]) {
    const argv = doctor.commands[key];
    assert.equal(argv.filter((arg) => arg === "-v").length, 1, key);
    const mount = argv[argv.indexOf("-v") + 1];
    assert.match(mount, /:\/work$/);
    assert.ok(argv.includes("--rm"));
    assert.ok(argv.includes("-w"));
    assert.equal(argv[argv.indexOf("-w") + 1], "/work");
    assert.ok(argv.includes("-e"));
    assert.ok(argv.includes("SPECSTAR_SANDBOX_PORT=43111"));
    assert.ok(argv.includes("--network"));
    assert.equal(argv[argv.indexOf("--network") + 1], "none");
    assert.equal(argv.includes("-p"), false);
    assert.equal(argv.includes("/var/run/docker.sock"), false);
  }
  const egress = doctor.egress.scripted;
  assert.equal(egress[egress.indexOf("--network") + 1], "bridge");
  assert.ok(egress.includes("HTTPS_PROXY=http://specstar-proxy:9"));
  assert.ok(egress.includes("SPECSTAR_EGRESS_HOSTS=opencode.ai"));
  assert.equal(doctor.fallback, null);
  assert.equal(doctor.network, "none");

  const claude = doctor.commands.claude.join(" ");
  assert.match(claude, /claude --print --output-format stream-json --verbose --permission-mode bypassPermissions --model MODEL/);
  const codex = doctor.commands.codex.join(" ");
  assert.match(codex, /codex exec --json --sandbox workspace-write --skip-git-repo-check --model MODEL/);
  const opencode = doctor.commands.opencode.join(" ");
  assert.match(opencode, /opencode run --format json --auto --model MODEL --standalone/);

  const probeRun = await specstar(["sandbox", "probe", "--json"]);
  const probe = jsonBlock(probeRun.stdout);
  if (probe.dockerAvailable) {
    assert.equal(probeRun.code, 0, probeRun.stderr);
    assert.equal(probe.dockerExecuted, true);
    assert.equal(probe.echoed, String(probe.port));
  } else {
    assert.notEqual(probeRun.code, 0);
    assert.equal(probe.dockerExecuted, false);
    assert.equal(probe.localExecuted, false);
    assert.match(probe.note, /--unsafe-local/);
    assert.ok(probe.command.includes("--network"));
    assert.equal(probe.command[probe.command.indexOf("--network") + 1], "none");
    const unsafeRun = await specstar(["sandbox", "probe", "--unsafe-local", "--json"]);
    assert.equal(unsafeRun.code, 0, unsafeRun.stderr);
    assert.match(unsafeRun.stderr, /WARNING: --unsafe-local/);
    const unsafe = jsonBlock(unsafeRun.stdout);
    assert.equal(unsafe.localExecuted, true);
    assert.equal(unsafe.echoed, String(unsafe.port));
  }

  for (const runner of ["claude", "codex", "opencode"]) {
    const argvRun = await specstar(["runner", "argv", "--runner", runner, "--model", "demo-model", "--json"]);
    assert.equal(argvRun.code, 0, argvRun.stderr);
    const invocation = jsonBlock(argvRun.stdout);
    assert.ok(invocation.args.includes("--model"));
    assert.ok(invocation.args.includes("demo-model"));
  }
});

test("claude headless adapter is invoked with stream-json flags and its edits can land", async () => {
  const dir = await tempDir("adapter-");
  const scripts = await tempDir("adapter-scripts-");
  const bin = await tempDir("adapter-bin-");
  try {
    const init = await specstar(["init", "--no-sample", "--repo", dir, "--json"]);
    assert.equal(init.code, 0, init.stderr);
    const configured = await specstar(
      ["agent", "set", "implementor", "--model", "adapter-model-1", "--runner", "claude", "--repo", dir, "--json"],
      { cwd: dir },
    );
    assert.equal(configured.code, 0, configured.stderr);
    await setConfig(dir, [["auto_approve_plans = false", "auto_approve_plans = true"]]);

    const log = join(scripts, "claude-argv.log");
    const fake = [
      "#!/usr/bin/env node",
      "import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';",
      "appendFileSync(process.env.SPECSTAR_FAKE_LOG, JSON.stringify(process.argv.slice(2)) + '\\n');",
      "const prompt = readFileSync('.specstar/task/prompt.md', 'utf8');",
      "const phase = (prompt.match(/^Phase: (.+)$/m) || [])[1];",
      "const anchors = phase === 'plan' ? ['fn:marker'] : [];",
      "if (phase === 'execute') {",
      "  mkdirSync('src', { recursive: true });",
      "  writeFileSync('src/marker.txt', 'from-claude\\n');",
      "}",
      "const fence = String.fromCharCode(96).repeat(3);",
      "const text = fence + 'specstar-result\\n' + JSON.stringify({ ok: true, summary: 'claude ' + phase, anchors }) + '\\n' + fence;",
      "process.stdout.write(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] } }) + '\\n');",
      "process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', result: text }) + '\\n');",
      "",
    ].join("\n");
    await mkdir(bin, { recursive: true });
    await writeFile(join(bin, "claude"), fake);
    await chmod(join(bin, "claude"), 0o755);

    await writeJson(join(scripts, "0001", "r1", "execute-tester.json"), {
      ok: true,
      summary: "assert claude output",
      files: [
        {
          path: "tests/cases/0001-marker.mjs",
          contents:
            "// @feature: 0001\nimport { readFileSync } from 'node:fs';\nimport assert from 'node:assert/strict';\nassert.equal(readFileSync('src/marker.txt','utf8'), 'from-claude\\n');\n",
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
        title: "Claude marker",
        criteria: ["`src/marker.txt` contains `from-claude`."],
        contract: ["Command `node tests/cases/0001-marker.mjs` exits 0."],
        anchors: ["fn:marker"],
      }),
    );
    const landed = await specstar(
      ["feature", "new", "claude-marker", "--body-file", bodyFile, "--repo", dir, "--json"],
      {
        cwd: dir,
        env: {
          SPECSTAR_SCRIPTED_DIR: scripts,
          SPECSTAR_FAKE_LOG: log,
          PATH: `${bin}:${process.env.PATH}`,
        },
      },
    );
    assert.equal(landed.code, 0, landed.stderr + landed.stdout);
    const recorded = (await (await import("node:fs/promises")).readFile(log, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
    assert.ok(recorded.length >= 2);
    for (const argv of recorded) {
      assert.ok(argv.includes("--print"));
      assert.ok(argv.includes("--output-format"));
      assert.ok(argv.includes("stream-json"));
      assert.ok(argv.includes("--verbose"));
      assert.ok(argv.includes("--permission-mode"));
      assert.ok(argv.includes("bypassPermissions"));
      assert.ok(argv.includes("--model"));
      assert.ok(argv.includes("adapter-model-1"));
    }
    const marker = await git(dir, ["show", "HEAD:src/marker.txt"]);
    assert.equal(marker.stdout, "from-claude\n");
    const trailers = (await git(dir, ["log", "-1", "--format=%B"])).stdout;
    assert.match(trailers, /Implementor-Model: adapter-model-1/);
    assert.match(trailers, /Verifier-Result: pass/);
  } finally {
    await remove(dir);
    await remove(scripts);
    await remove(bin);
  }
});

test("a rate-limited coding CLI is retried instead of failing the run", async () => {
  const dir = await tempDir("ratelimit-");
  const bin = await tempDir("ratelimit-bin-");
  const state = await tempDir("ratelimit-state-");
  try {
    const init = await specstar(["init", "--no-sample", "--repo", dir, "--json"]);
    assert.equal(init.code, 0, init.stderr);
    const set = await specstar(["agent", "set", "sanity", "--model", "free-model", "--runner", "opencode", "--repo", dir, "--json"], { cwd: dir });
    assert.equal(set.code, 0, set.stderr);
    const fake = [
      "#!/usr/bin/env node",
      "import { existsSync, writeFileSync } from 'node:fs';",
      "const flag = process.env.SPECSTAR_FAKE_STATE + '/limited-once';",
      "if (!existsSync(flag)) {",
      "  writeFileSync(flag, '1');",
      "  process.stdout.write(JSON.stringify({ type: 'error', error: { type: 'provider.free-limit', status: 429 } }) + '\\n');",
      "  process.exit(1);",
      "}",
      "const fence = String.fromCharCode(96).repeat(3);",
      "process.stdout.write(fence + 'specstar-result\\n' + JSON.stringify({ ok: true, summary: 'clear', anchors: [] }) + '\\n' + fence + '\\n');",
      "",
    ].join("\n");
    await writeFile(join(bin, "opencode"), fake);
    await chmod(join(bin, "opencode"), 0o755);
    const bodyFile = join(state, "body.md");
    await writeFile(bodyFile, featureBody({ title: "Rate limit", criteria: ["`src/x.txt` exists."], contract: ["Command `test -f src/x.txt` exits 0."], anchors: ["file:src/x.txt"] }));
    const run = await specstar(["feature", "new", "rate-limit", "--body-file", bodyFile, "--repo", dir, "--json"], {
      cwd: dir,
      env: { PATH: `${bin}:${process.env.PATH}`, SPECSTAR_FAKE_STATE: state, SPECSTAR_RATE_LIMIT_WAIT_MS: "10" },
    });
    assert.match(run.stderr, /rate limited; retry 1\/6/);
    assert.doesNotMatch(run.stdout + run.stderr, /opencode exited 1/);
  } finally {
    await remove(dir);
    await remove(bin);
    await remove(state);
  }
});
