import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { remove, setConfig, specstar, tempDir } from "./harness.mjs";

const dist = (name) => import(new URL(`../dist/${name}`, import.meta.url));

function fakeOllama(models) {
  const server = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url === "/api/tags") res.end(JSON.stringify({ models: models.map((name) => ({ name, model: name })) }));
    else if (req.url === "/v1/models") res.end(JSON.stringify({ data: [{ id: "fake" }] }));
    else res.writeHead(404).end("{}");
  });
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve({ server, url: `http://127.0.0.1:${server.address().port}` })),
  );
}

test("init defaults to a local Ollama model with a socket-only network", async () => {
  const dir = await tempDir("ollama-init-");
  try {
    const init = await specstar(["init", "--repo", dir, "--json"]);
    assert.equal(init.code, 0, init.stderr);
    const config = await readFile(join(dir, ".specstar", "config.toml"), "utf8");
    const { OLLAMA_MODEL } = await dist("ollama.js");
    assert.equal(OLLAMA_MODEL, "ollama/qwen3:8b");
    assert.equal((config.match(/model = "ollama\/qwen3:8b"/g) ?? []).length, 4);
    assert.equal((config.match(/runner = "opencode"/g) ?? []).length, 4);
    assert.match(config, /network = "ollama"/);
    assert.match(config, /ollama_url = "http:\/\/127\.0\.0\.1:11434"/);
    assert.match(config, /egress_hosts = ""/);
  } finally {
    await remove(dir);
  }
});

test("--preset cloud-free keeps the free cloud model with egress to opencode.ai", async () => {
  const dir = await tempDir("ollama-cloud-");
  try {
    const init = await specstar(["init", "--repo", dir, "--preset", "cloud-free", "--json"]);
    assert.equal(init.code, 0, init.stderr);
    const config = await readFile(join(dir, ".specstar", "config.toml"), "utf8");
    assert.equal((config.match(/model = "opencode\/big-pickle"/g) ?? []).length, 4);
    assert.match(config, /network = "egress"/);
    assert.match(config, /egress_hosts = "opencode\.ai"/);
    const bad = await specstar(["init", "--repo", dir, "--preset", "nope"]);
    assert.notEqual(bad.code, 0);
  } finally {
    await remove(dir);
  }
});

test("checkOllama reports ok, missing model, and unreachable with a one-line fix", async () => {
  const { checkOllama } = await dist("ollama.js");
  const { server, url } = await fakeOllama(["qwen3:8b"]);
  try {
    assert.equal((await checkOllama(url, "qwen3:8b")).state, "ok");
    const missing = await checkOllama(url, "other:1b");
    assert.equal(missing.state, "missing-model");
    assert.equal(missing.fix, "ollama pull other:1b");
  } finally {
    server.close();
  }
  const down = await checkOllama("http://127.0.0.1:9", "qwen3:8b", 500);
  assert.equal(down.state, "unreachable");
  assert.match(down.fix, /ollama pull qwen3:8b/);
});

test("doctor warns loudly and exits 1 when Ollama is down; init still succeeds", async () => {
  const dir = await tempDir("ollama-doctor-");
  try {
    const init = await specstar(["init", "--repo", dir]);
    assert.equal(init.code, 0, init.stderr);
    await setConfig(dir, [['ollama_url = "http://127.0.0.1:11434"', 'ollama_url = "http://127.0.0.1:9"']]);
    const down = await specstar(["doctor", "--repo", dir]);
    assert.equal(down.code, 1);
    assert.match(down.stdout, /!! Ollama: Ollama is not reachable/);
    assert.match(down.stdout, /ollama pull qwen3:8b/);
    assert.match(down.stdout, /scripted runner/);
    const { server, url } = await fakeOllama(["qwen3:8b"]);
    try {
      await setConfig(dir, [['ollama_url = "http://127.0.0.1:9"', `ollama_url = "${url}"`]]);
      const ok = await specstar(["doctor", "--repo", dir]);
      assert.equal(ok.code, 0, ok.stdout + ok.stderr);
      assert.match(ok.stdout, /Ollama: ok, qwen3:8b ready/);
    } finally {
      server.close();
    }
  } finally {
    await remove(dir);
  }
});

test("opencode provider config points at the relay and keeps the headless denies", async () => {
  const { mergeOllamaConfig, wrapWithRelay } = await dist("ollama.js");
  const merged = JSON.parse(mergeOllamaConfig('{"permission":{"websearch":"deny"}}', "http://127.0.0.1:11434/v1", "qwen3:8b"));
  assert.equal(merged.permission.websearch, "deny");
  assert.equal(merged.provider.ollama.options.baseURL, "http://127.0.0.1:11434/v1");
  assert.ok(merged.provider.ollama.models["qwen3:8b"]);
  assert.equal(wrapWithRelay(["opencode", "run"]).slice(-2).join(" "), "opencode run");
});

const hasDocker = (() => {
  try {
    execFileSync("docker", ["image", "inspect", "specstar-sandbox:m1"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

test("in Docker the agent reaches Ollama only via the socket and has no other network", { skip: !hasDocker }, async () => {
  const { createSandbox } = await dist("sandbox.js");
  const { server, url } = await fakeOllama(["qwen3:8b"]);
  const dir = await tempDir("ollama-sock-");
  try {
    const sandbox = await createSandbox({ mode: "docker", port: 43999, cloneDir: dir, dockerAvailable: true, network: "ollama", ollamaUrl: url });
    const script =
      'sleep 1; echo "OLLAMA:$(node -e \'require("http").get("http://127.0.0.1:11434/v1/models",r=>{let d="";r.on("data",c=>d+=c);r.on("end",()=>console.log(d))})\')"; ' +
      'echo "NET:$(node -e \'require("net").connect({host:"1.1.1.1",port:443,timeout:2000}).on("connect",()=>console.log("OPEN")).on("error",()=>console.log("BLOCKED")).on("timeout",()=>console.log("BLOCKED"))\')"; ' +
      'echo "CFG:$OPENCODE_CONFIG_CONTENT"';
    const result = await sandbox.exec("sh", ["-c", script, "x", "--model", "ollama/qwen3:8b"]);
    assert.match(result.stdout, /OLLAMA:\{"data":\[\{"id":"fake"\}\]\}/, result.stdout + result.stderr);
    assert.match(result.stdout, /NET:BLOCKED/);
    assert.match(result.stdout, /CFG:.*ollama/);
    assert.equal(sandbox.lastCommand[sandbox.lastCommand.indexOf("--network") + 1], "none");
  } finally {
    server.close();
    await remove(dir);
  }
});
