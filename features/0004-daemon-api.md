---
id: "0004"
slug: "daemon-api"
title: "Local HTTP and SSE daemon"
supersedes: []
revision: 1
---

# Local HTTP and SSE daemon

## Success criteria

- `specstar serve` listens on `127.0.0.1` at port 4310 by default, or at `--port`.
- `GET /api/health` returns milestone 1.
- `GET /api/events` is a server-sent event stream of run phases.
- `POST /api/features` creates a feature and starts a run.
- `POST /api/runs/:id/approve` passes the plan gate and continues until the next gate or a land.
- `PUT /api/agents/:name/prompt` commits the new prompt by itself.

## Observable runtime contract

- `GET /api/health` returns HTTP 200 and JSON `{"ok":true,"service":"specstar","milestone":1}`.
- `GET /api/events` responds with `Content-Type: text/event-stream` and emits `run.phase` or `run.waiting` while a feature run is in progress.
- After `POST /api/runs/:id/approve` on a passing feature, `GET /api/runs/:id` reports `status: landed` and `main` has a `Feature:` trailer.
- `PUT /api/agents/implementor/prompt` returns a commit whose only path is `.specstar/prompts/implementor.md`.

## Anchors

- route:GET /api/health
- route:GET /api/events
- route:POST /api/features
- route:POST /api/runs/:id/approve
