---
id: "0006"
slug: "studio"
title: "Studio for the pipeline, the stream, and the terminal"
supersedes: []
revision: 1
---
# Studio for the pipeline, the stream, and the terminal

## Success criteria

- `specstar serve` returns an HTML studio at `/` with the pipeline, features, composer, approvals, agents, and sandbox.
- `specstar ui --once` prints those same five sections and exits.
- `specstar status` and `specstar log` show feature `0005` and its land trailers.
- `src/studio-mark.ts` exports the feature id `0006`.

## Observable runtime contract

- Command `node dist/cli.js ui --once` exits 0 and its stdout contains `Pipeline` and `Sandbox`.
- `GET /api/overview` returns JSON whose `features` include id `0005` with `Verifier-Result`.
- `GET /api/features/preview` rejects a contract that names no command, route, or return value.

## Anchors

- cmd:specstar ui --once
- route:GET /api/overview
