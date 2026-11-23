# Specstar

Specstar runs a feature from a written spec to a merge on `main`. Four agents share the spec and nothing else: a sanity checker, an implementor, a tester, and a verifier. The implementor and the tester each get a blind clone of `main`, so the other agent's branch is not in their object store. When the new blackbox suite fails, Specstar opens a risk-graded spec PR against the original feature branch instead of patching the code in place.

Milestone 1 is the local engine: Git-committed prompts, the four agents, blind clones, a Docker sandbox with a local fallback, directory ownership, the spec-PR loop, and a daemon on `127.0.0.1:4310`.

## Requirements

- Node.js 22 or newer
- Git
- Docker, if you want agent commands to run in the sandbox image. Without a daemon, Specstar uses the local sandbox and says so.
- One of [Claude Code](https://docs.anthropic.com/en/docs/claude-code), [Codex CLI](https://learn.chatgpt.com/docs/non-interactive-mode), or [OpenCode](https://opencode.ai/docs/cli/commands) when you want a live coding agent. The default runner is `scripted`, which needs no API key.

## Run it locally

```bash
npm install
npm run build
node dist/cli.js init
node dist/cli.js feature new my-feature --title "Say what the user can observe"
node dist/cli.js status
node dist/cli.js approve
```

`init` writes `.specstar/config.toml` and the four prompts under `.specstar/prompts/`, and commits them. `feature new` creates `features/NNNN-slug.md` on `refs/specstar/feat/NNNN` and runs until the plan gate. `approve` continues execution and verification. A passing run merges to `main` with these trailers:

```
Feature: 0001
Feature-Revision: 1
Prompts-Commit: <git sha of .specstar/prompts>
Specstar-Run: <run id>
Implementor-Model: <model>
Tester-Model: <model>
Verifier-Result: pass
```

A failing run opens `refs/specstar/suggest/<id>/<n>` whose parent is the feature branch. `approve` merges that suggestion back onto `refs/specstar/feat/<id>` and starts the next cycle. Set `auto_merge_max_risk` to `low`, `medium`, or `high` to merge suggestions at or below that risk automatically, up to `max_auto_rounds`. The default is `none` (always manual).

## Web studio

`specstar serve` is the studio, not only an API. Open [http://127.0.0.1:4310](http://127.0.0.1:4310) for the pipeline board, feature timeline, composer, spec-PR approvals, agent prompt editor, and sandbox inspector. The page is served by the daemon. It does not load a CDN. Live runs arrive on `GET /api/events`.

```bash
node dist/cli.js serve
# http://127.0.0.1:4310
```

## Terminal studio

```bash
node dist/cli.js status
node dist/cli.js log
node dist/cli.js ui
node dist/cli.js dashboard --once
```

`status` draws the four-stage pipeline, the feature stream, open spec PRs, the agent table, and the sandbox mode. `log` is the provenance timeline: each feature, its supersedes list, and the land trailers. `ui` (alias `dashboard`) is a full-screen view. Keys: `1`–`5` or `h`/`l` to switch Pipeline, Features, Spec PRs, Agents, and Sandbox; `j`/`k` to select; `q` to quit. `--once`, a pipe, or `NO_COLOR=1` prints a single frame and exits.

Leave the daemon up and drive the same flow over HTTP:

```bash
node dist/cli.js serve
# listens on http://127.0.0.1:4310
```

| Method | Path | What it does |
| --- | --- | --- |
| GET | `/api/health` | Liveness, milestone 1 |
| GET | `/api/events` | Server-sent events for the run |
| GET | `/api/status` | Recent runs |
| POST | `/api/features` | Create a feature and start it |
| POST | `/api/runs/:id/approve` | Pass the current gate |
| PUT | `/api/agents/:name/prompt` | Commit a new prompt |

`specstar start` initializes the repo if needed, then serves.

## Agents, models, and prompts

```bash
node dist/cli.js agent set implementor --model claude-sonnet-4-5 --runner claude
node dist/cli.js agent set tester --model gpt-5.4 --runner codex
node dist/cli.js agent set verifier --model opencode/claude-sonnet-4-5 --runner opencode
node dist/cli.js agent prompt implementor --file ./my-implementor.md
```

Prompt edits are their own commits. Each agent keeps its own model and runner. Runners:

| Runner | Command Specstar executes |
| --- | --- |
| `scripted` | Applies JSON actions from `SPECSTAR_SCRIPTED_DIR/<feature>/r<round>/` or a `specstar-scripted` fence in the feature. No network. |
| `claude` | `claude --print --output-format stream-json --verbose --permission-mode bypassPermissions --model <model>` |
| `codex` | `codex exec --json --sandbox workspace-write --skip-git-repo-check --model <model>` |
| `opencode` | `opencode run --format json --auto --model <model>` |

Put the API key in the environment those CLIs already use (`ANTHROPIC_API_KEY`, Codex login, or the provider key OpenCode expects). Specstar reads a `specstar-result` JSON fence from the stream.

## Docker sandbox

`sandbox = "auto"` in `.specstar/config.toml` uses Docker when `docker info` succeeds and the local sandbox otherwise. `sandbox = "docker"` refuses to start without a daemon. `sandbox = "local"` never calls Docker.

The image is `sandbox/Dockerfile`. It does not copy the repository. A run mounts only the agent's blind clone:

```bash
docker run --rm --network bridge \
  -e SPECSTAR_SANDBOX_PORT=<port> -e PORT=<port> \
  -p <port>:<port> \
  -v <clone>:/work -w /work \
  specstar-sandbox:m1 \
  node .specstar/task/entry.cjs
```

Coding CLIs use the same shape with their own argv. The image is Debian with Git, Python 3, and Node. Install Claude Code, Codex, or OpenCode into a derived image if those runners should execute inside the container; otherwise set `sandbox = "local"` and run the CLI on the host, still confined to the blind clone.

```bash
node dist/cli.js sandbox doctor
node dist/cli.js sandbox probe
```

`doctor` prints the Dockerfile and the docker argv. `probe` runs a container when Docker is available, and otherwise runs the same port injection in the local sandbox.

## Tests

```bash
npm test
```

The tests in `tests/` are blackbox: they create temporary Git repositories and drive the `specstar` CLI and the HTTP daemon. They cover blind clones, directory ownership, prompt commits and trailers, a three-feature run with a spec-PR loopback and a `supersedes` change, the SSE lifecycle, and the Docker command line. `tests/manifest.json` is the suite the verifier runs when Specstar is pointed at this repository.

## Layout

- `features/NNNN-slug.md` — feature specs. In-progress specs live on `refs/specstar/feat/<id>` until they land.
- `.specstar/prompts/*.md` — the four agent prompts, committed.
- `.specstar/config.toml` — port, sandbox, auto-merge policy, per-agent model and runner.
- `tests/manifest.json` — blackbox cases. A case belongs to a feature id. The tester may change a case only when the active feature supersedes that id.
- `sandbox/Dockerfile` — the agent image.
