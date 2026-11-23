import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { EventEmitter } from "node:events";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { isAgentName, loadConfig, type RunnerKind } from "./config.js";
import {
  approveRun,
  getRun,
  initRepo,
  launchFeature,
  listRuns,
  readPrompt,
  setAgent,
  setPrompt,
  createFeature,
  type Emit,
  type RunState,
} from "./pipeline.js";
import { describeSandbox } from "./sandbox.js";
import { SpecstarError } from "./util.js";

interface BusEvent {
  id: number;
  type: string;
  data: unknown;
}

export interface Daemon {
  port: number;
  url: string;
  close: () => Promise<void>;
}

export async function serve(repo: string, port: number): Promise<Daemon> {
  const bus = new EventEmitter();
  bus.setMaxListeners(50);
  let seq = 0;
  const recent: BusEvent[] = [];
  const emit: Emit = (type, data) => {
    const event: BusEvent = { id: ++seq, type, data };
    recent.push(event);
    if (recent.length > 200) recent.shift();
    bus.emit("event", event);
  };

  const server = createServer(async (req, res) => {
    try {
      await route(repo, req, res, emit, recent, bus);
    } catch (error) {
      const status = error instanceof SpecstarError ? 400 : 500;
      sendJson(res, status, {
        error: error instanceof Error ? error.message : String(error),
        code: error instanceof SpecstarError ? error.code : "internal",
      });
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  const actual = typeof address === "object" && address ? address.port : port;
  return {
    port: actual,
    url: `http://127.0.0.1:${actual}`,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}

async function route(
  repo: string,
  req: IncomingMessage,
  res: ServerResponse,
  emit: Emit,
  recent: BusEvent[],
  bus: EventEmitter,
): Promise<void> {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  const path = url.pathname;
  const method = req.method ?? "GET";

  if (method === "GET" && path === "/api/health") {
    sendJson(res, 200, { ok: true, service: "specstar", milestone: 1 });
    return;
  }
  if (method === "GET" && path === "/api/events") {
    writeSse(req, res, recent, bus);
    return;
  }
  if (method === "GET" && path === "/api/status") {
    const runs = await listRuns(repo);
    sendJson(res, 200, { runs, latest: runs[0] ?? null });
    return;
  }
  if (method === "GET" && path === "/api/runs") {
    sendJson(res, 200, { runs: await listRuns(repo) });
    return;
  }
  if (method === "GET" && path === "/api/sandbox") {
    sendJson(res, 200, await describeSandbox());
    return;
  }
  if (method === "GET" && path === "/api/agents") {
    const config = await loadConfig(repo);
    sendJson(res, 200, { agents: config.agents });
    return;
  }
  if (method === "GET" && path === "/api/spec-prs") {
    sendJson(res, 200, { specPrs: await readSpecPrs(repo) });
    return;
  }
  if (method === "POST" && path === "/api/init") {
    sendJson(res, 200, await initRepo(repo));
    return;
  }
  if (method === "POST" && path === "/api/shutdown") {
    sendJson(res, 200, { ok: true });
    setTimeout(() => process.exit(0), 20);
    return;
  }

  const prompt = path.match(/^\/api\/agents\/([a-z]+)\/prompt$/);
  if (prompt && isAgentName(prompt[1])) {
    if (method === "GET") {
      sendJson(res, 200, { agent: prompt[1], content: await readPrompt(repo, prompt[1]) });
      return;
    }
    if (method === "PUT") {
      const body = await readBody(req);
      const content = String(body.content ?? "");
      if (!content.trim()) throw new SpecstarError("prompt content is required", "invalid_prompt");
      const result = await setPrompt(repo, prompt[1], content);
      emit("prompt.updated", { agent: prompt[1], commit: result.commit });
      sendJson(res, 200, { agent: prompt[1], ...result });
      return;
    }
  }

  const agent = path.match(/^\/api\/agents\/([a-z]+)$/);
  if (agent && method === "PATCH" && isAgentName(agent[1])) {
    const body = await readBody(req);
    const result = await setAgent(repo, agent[1], {
      model: body.model ? String(body.model) : undefined,
      runner: body.runner ? (String(body.runner) as RunnerKind) : undefined,
    });
    sendJson(res, 200, { agent: agent[1], ...result });
    return;
  }

  if (method === "POST" && path === "/api/features") {
    const body = await readBody(req);
    const feature = await createFeature(repo, {
      slug: String(body.slug ?? ""),
      title: body.title ? String(body.title) : undefined,
      body: body.body ? String(body.body) : undefined,
      supersedes: Array.isArray(body.supersedes) ? body.supersedes.map(String) : undefined,
    });
    if (body.start === false) {
      sendJson(res, 201, { feature, run: null });
      return;
    }
    const wait = body.wait === true;
    const run = await launchFeature(repo, feature.id, { wait, emit });
    sendJson(res, wait ? 200 : 202, { feature, run });
    return;
  }

  const featureRun = path.match(/^\/api\/features\/(\d{4})\/run$/);
  if (featureRun && method === "POST") {
    const body = await readBody(req).catch(() => ({} as Record<string, unknown>));
    const run = await launchFeature(repo, featureRun[1], { wait: body.wait === true, emit });
    sendJson(res, 200, { run });
    return;
  }

  const runGet = path.match(/^\/api\/runs\/([^/]+)$/);
  if (runGet && method === "GET") {
    sendJson(res, 200, { run: await getRun(repo, decodeURIComponent(runGet[1])) });
    return;
  }
  const runApprove = path.match(/^\/api\/runs\/([^/]+)\/approve$/);
  if (runApprove && method === "POST") {
    const run = await approveRun(repo, decodeURIComponent(runApprove[1]), emit);
    sendJson(res, 200, { run });
    return;
  }

  const specMerge = path.match(/^\/api\/spec-prs\/(\d{4})\/(\d+)\/merge$/);
  if (specMerge && method === "POST") {
    const runs = await listRuns(repo);
    const featureId = specMerge[1];
    const n = Number(specMerge[2]);
    const run = runs.find((item) =>
      item.specPrs.some((pr) => pr.featureId === featureId && pr.n === n && pr.state === "open"),
    );
    if (!run) throw new SpecstarError(`no open spec PR ${featureId}/${n}`, "spec_pr_missing");
    const merged = await approveRun(repo, run.id, emit);
    sendJson(res, 200, { run: merged });
    return;
  }

  sendJson(res, 404, { error: `no route ${method} ${path}` });
}

function writeSse(req: IncomingMessage, res: ServerResponse, recent: BusEvent[], bus: EventEmitter): void {
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
  });
  res.write(`event: ready\ndata: ${JSON.stringify({ ok: true })}\n\n`);
  for (const event of recent) writeEvent(res, event);
  const onEvent = (event: BusEvent) => writeEvent(res, event);
  bus.on("event", onEvent);
  const heartbeat = setInterval(() => {
    res.write(`: ping\n\n`);
  }, 15000);
  req.on("close", () => {
    clearInterval(heartbeat);
    bus.off("event", onEvent);
  });
}

function writeEvent(res: ServerResponse, event: BusEvent): void {
  res.write(`id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify(event.data)}\n\n`);
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  const parsed = JSON.parse(raw) as unknown;
  if (!parsed || typeof parsed !== "object") throw new SpecstarError("JSON body must be an object", "invalid_json");
  return parsed as Record<string, unknown>;
}

async function readSpecPrs(repo: string): Promise<unknown[]> {
  const dir = join(repo, ".specstar", "spec-prs");
  let names: string[] = [];
  try {
    names = (await readdir(dir)).filter((name) => name.endsWith(".json"));
  } catch {
    return [];
  }
  const records = [];
  for (const name of names) {
    records.push(JSON.parse(await readFile(join(dir, name), "utf8")));
  }
  return records;
}

export type { RunState };
