# Specstar

<a href="docs/demo/specstar.mp4"><img src="docs/demo/poster.png" alt="Specstar demo: a live free model builds specs; a conflicting spec is rejected." width="720"></a>

**Demo** · [`docs/demo/specstar.mp4`](docs/demo/specstar.mp4) · 2:58 · live `opencode/big-pickle` (free cloud, `--preset cloud-free`) in Docker, egress only to `opencode.ai`. Four specs; **0003 is rejected at the gate**, then lands as 0004 with `supersedes`. Model work at 40×, 0002 at 12×; the clock is real time (~13 min). 15 blackbox cases pass at the end.

| Rejected | Behaviours |
| --- | --- |
| ![Rejected at sanity](docs/demo/rejected.png) | ![Behaviours](docs/demo/behaviours.png) |

```mermaid
flowchart LR
  S[spec] --> A[Sanity] --> G{plan gate}
  G --> I[Implementor<br/>app only] & T[Tester<br/>tests/ only]
  I & T --> V[Verifier<br/>runs every case]
  V -- pass --> M[(main + trailers)]
  V -- fail --> P[spec PR<br/>risk-graded] --> G
```

Four agents share the spec and nothing else. Each gets a plain export of one commit, with no `.git`. Specstar diffs the tree, enforces ownership, and commits.

## Requirements

| Need | Why |
| --- | --- |
| Node.js 22+ and Git | Specstar itself. Agents get no git. |
| Docker | Agents run in `sandbox/Dockerfile` (built on first run). No daemon → Specstar stops. `--unsafe-local` is the dev/CI escape hatch and warns. |
| OpenCode on `PATH` | Default runner. Missing → the `scripted` fallback runs. Claude Code and Codex work too. |
| [Ollama](https://ollama.com) + `ollama pull qwen3:8b` | Default model, local, no key. ~5 GB download, 16 GB RAM; a GPU makes it usable. Not reachable or not pulled → loud notice, `scripted` fallback. Put it on a GPU builder via `[remote]` below. |
| `SPECSTAR_AGENT_TIMEOUT_MS` | Per-agent run limit, default 300000. Raise it for slow free models. |
| Ollama context | Agents send long prompts: start it with `OLLAMA_CONTEXT_LENGTH=32768 ollama serve`. |

## Quick start

```bash
npm install && npm run build && npm link   # puts `specstar` on PATH
cd my-project && git init
specstar init                      # --no-sample skips features/0001-hello-specstar.md
specstar doctor                    # Docker ok? Ollama up? model pulled? (else: ollama pull qwen3:8b)
specstar serve                     # http://127.0.0.1:4310 → Composer → Approvals
```

`init` writes and commits:

| File | Default |
| --- | --- |
| `.specstar/prompts/*.md` | four agent prompts |
| `.specstar/config.toml` | runner `opencode`, model `ollama/qwen3:8b`, `fallback_runner = "scripted"` |
| | `network = "ollama"` (still `--network none`), `ollama_url = "http://127.0.0.1:11434"`, `auto_approve_plans = false` |
| | ownership: implementor not in `tests/ features/ .specstar/`; tester only in `tests/` |
| | `spec_rewrite = "modify"` (`off` = use specs raw; frontmatter `rewrite:` overrides per feature) |
| | `[remote] transport = "local"`, `host = ""` |
| `features/0001-hello-specstar.md` | sample spec (skip with `--no-sample`) |

CLI instead of the studio:

```bash
specstar feature new greet --title "Greet by name" --body-file greet.md
specstar approve        # plan gate, or merge an open spec PR
```

### Presets

| `specstar init …` | Model | Network |
| --- | --- | --- |
| *(default)* `--preset ollama` | `ollama/qwen3:8b`, local | `ollama`: no network, one socket to `ollama_url` |
| `--preset cloud-free` | `opencode/big-pickle`, free cloud, no key | `egress` to `opencode.ai` only |

Change the model per role: `specstar agent set implementor --model ollama/<tag>`. The demo above used `cloud-free`; the Ollama default has not been recorded.

Cloud free tier: HTTP 429 is retried: `SPECSTAR_RATE_LIMIT_RETRIES` (default 6) × `SPECSTAR_RATE_LIMIT_WAIT_MS` (default 60000).

## Isolation

| | Implementor | Tester | Verifier / Sanity |
| --- | --- | --- | --- |
| Sees | `git archive` of `main`, no `.git` | same | merged tree |
| May write | app tree (not `tests/ features/ .specstar/`) | `tests/` only | nothing |
| Network | `--network none` (Ollama via one unix socket), or `egress` via allowlist | same | same |

Specstar diffs each tree, rejects ownership violations, and makes every commit itself.

```toml
network = "ollama"            # default: docker --network none + a unix socket to ollama_url
ollama_url = "http://127.0.0.1:11434"
```

How `ollama` works: Specstar listens on a temporary unix socket that forwards to `ollama_url` only, mounts that one socket into the container, and a tiny relay there serves it on `127.0.0.1:11434`. OpenCode gets an `ollama` provider (`@ai-sdk/openai-compatible`) through `OPENCODE_CONFIG_CONTENT`. The container has no network interface: nothing else is reachable. Needs Docker on Linux (unix sockets do not cross Docker Desktop's VM on macOS/Windows; use `cloud-free` there, or a Linux builder).

```toml
network = "egress"            # cloud models; default "none"
egress_hosts = "opencode.ai"  # HTTPS CONNECT on 443 only; empty list is refused
```

Add `api.anthropic.com` or `api.openai.com` only for Claude or Codex roles. In the container, OpenCode runs with web search, web fetch, and questions denied (`OPENCODE_CONFIG_CONTENT`), since a headless run cannot answer them.

`--unsafe-local` skips Docker, prints a warning, and runs agents on this machine. Dev and CI only; never on a repo you do not trust.

Remote builder (off until you set it):

```toml
[remote]
transport = "ssh"          # default "local"
host = "builder.local"     # default ""
user = "specstar"
identity = "~/.ssh/specstar_ed25519"
```

Specstar keeps the clone locally and runs only the coding CLI over SSH, on a host that sees the same path. A remote machine with a GPU is the natural home for Ollama: `ollama_url` is then read on that host, so keep `http://127.0.0.1:11434` and run `ollama serve` there.

## Spec rewrite

| `spec_rewrite` | Sanity gate | Raw text |
| --- | --- | --- |
| `modify` (default) | rewrites into Intent / Behaviour / Anchors; commits it with a `Spec-Rewrite` trailer | kept as reference at `refs/specstar/raw/<id>`; never given to implementor or tester |
| `off` | validates only; unclear specs are still rejected | the spec as written |

## Rejection

A run that cannot land shows **Rejected** on its pipeline step (studio and `specstar ui`): sanity, ownership (offending paths) or verify (failed cases, expected vs got, risk). Verify failures open a spec PR: merge or dismiss it.

## Behaviours

Each `## Anchors` entry maps to the blackbox case that asserts it. Coverage is derived (declared `anchors` in `tests/manifest.json`, else case-name match), shown as pass / fail / untested / unrun, with the feature that supersedes it.

## Landing and spec PRs

```
Feature: 0001
Feature-Revision: 1
Prompts-Commit: <sha of .specstar/prompts>
Specstar-Run: <run id>
Implementor-Model: <model>
Tester-Model: <model>
Verifier-Result: pass
```

A failing suite opens `refs/specstar/suggest/<id>/<n>` (risk `low`/`medium`/`high`) against the feature branch. Merge it in Approvals or with `specstar approve`; the next round starts. `auto_merge_max_risk` (default `none`) and `max_auto_rounds` allow auto-merge.

## Studio and CLI

`specstar serve` → [http://127.0.0.1:4310](http://127.0.0.1:4310): Pipeline, Features, Composer, Approvals, Agents, Sandbox. No CDN; live runs on `GET /api/events`.

| Command | Shows / does |
| --- | --- |
| `specstar init [--no-sample] [--preset ollama\|cloud-free]` | scaffold and commit config, prompts, sample spec |
| `specstar serve` / `start` | studio + API (`start` inits first) |
| `specstar feature new <slug> --title … --body-file …` | create spec, run to the plan gate |
| `specstar approve [run]` | pass the plan gate or merge the open spec PR |
| `specstar status` | pipeline, features, spec PRs, agents, sandbox |
| `specstar log` | provenance timeline with trailers |
| `specstar behaviours [id] [--run]` | anchors → covering test case → pass / fail / untested / unrun |
| `specstar spec-pr reject\|merge <id>` | dismiss or merge an open spec PR |
| `specstar spec diff <id>` | raw → rewritten spec |
| `specstar feature new … --rewrite modify\|off` | per-feature override |
| `specstar ui` | full-screen view (`1`–`5`, `j`/`k`, `q`); `--once` prints one frame |
| `specstar agent set <agent> --runner … --model …` | per-role runner and model |
| `specstar agent prompt <agent> --file …` | prompt edit as its own commit |
| `specstar doctor` | Docker, Ollama reachable, model pulled; exit 1 + the fix if not |
| `specstar sandbox doctor` / `probe` | Dockerfile + docker argv / run a test container |
| `specstar runner argv --runner … --model …` | print the exact coding-CLI argv |

`serve`, `feature new`, `approve`, and `sandbox probe` accept `--unsafe-local`.

| Method | Path | Does |
| --- | --- | --- |
| GET | `/api/health` | liveness |
| GET | `/api/events` | server-sent run events |
| GET | `/api/status` | recent runs |
| POST | `/api/features` | create and start a feature |
| POST | `/api/runs/:id/approve` | pass the current gate |
| POST | `/api/spec-prs/:id/:n/merge` | merge a spec PR |
| POST | `/api/spec-prs/:id/:n/reject` | dismiss a spec PR |
| GET | `/api/behaviours` | anchors vs cases (`POST /api/behaviours/run` runs the suite) |
| GET | `/api/features/:id/rewrite` | raw vs rewritten spec and diff |
| PUT | `/api/agents/:name/prompt` | commit a new prompt |

## Runners

| Runner | Argv |
| --- | --- |
| `opencode` (default) | `opencode run --format json --auto --model <model> --standalone <prompt>` |
| `claude` | `claude --print --output-format stream-json --verbose --permission-mode bypassPermissions --model <model>` |
| `codex` | `codex exec --json --sandbox workspace-write --skip-git-repo-check --model <model>` |
| `scripted` | JSON actions from `SPECSTAR_SCRIPTED_DIR` or a `specstar-scripted` fence. No network. |

```bash
specstar agent set implementor --runner claude --model claude-sonnet-4-5
specstar agent set tester --runner codex --model gpt-5.4
```

Keys stay in the env those CLIs already use. Specstar reads a `specstar-result` JSON fence from the output.

## Docker sandbox

`sandbox/Dockerfile`: Debian, Node, Python 3, OpenCode. Built as `specstar-sandbox:m1` on first run. It copies nothing from the repo; a run mounts only the exported tree:

```bash
docker run --rm --network none -e SPECSTAR_SANDBOX_PORT=<port> -e PORT=<port> \
  -v <agent-tree>:/work -w /work specstar-sandbox:m1 <agent argv>
```

## Tests

```bash
npm test
```

Blackbox: temp Git repos driven through the CLI and the daemon, with `--unsafe-local` and fake or scripted runners. Covers git-less trees, ownership, missing Docker, trailers, a three-feature run with a spec-PR loopback, SSE, Docker argv, and rate-limit retries. Run it with no `opencode` on `PATH` so agents use the scripted fallback.

## Layout

| Path | What |
| --- | --- |
| `features/NNNN-slug.md` | specs (in progress on `refs/specstar/feat/<id>`) |
| `.specstar/prompts/*.md` | the four prompts |
| `.specstar/config.toml` | port, sandbox, network, auto-merge, per-agent runner and model |
| `tests/manifest.json` | blackbox cases, each owned by a feature id |
| `sandbox/Dockerfile` | agent image |

## License

Use and contribute only; no forks or selling. See [LICENSE](LICENSE).
