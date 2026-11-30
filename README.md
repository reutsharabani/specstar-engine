# Specstar

<a href="docs/demo/specstar.mp4"><img src="docs/demo/poster.png" alt="Specstar demo. Live opencode/big-pickle in Docker, egress limited to opencode.ai. 1:49." width="720"></a>

The demo is [`docs/demo/specstar.mp4`](docs/demo/specstar.mp4) (1:49, 1280×720). Agents ran in Docker with `network = "egress"` and `egress_hosts = "opencode.ai"`. The model is OpenCode's free `opencode/big-pickle`, with no API key. Trailers say `Implementor-Model: opencode/big-pickle` and `Tester-Model: opencode/big-pickle`. Model waits are shown at 8×. The clock is real elapsed time and finishes near 07:40.

Specstar runs a feature from a written spec to a merge on `main`. Four agents share the spec and nothing else: a sanity checker, an implementor, a tester, and a verifier. Each agent gets a plain export of one commit, with no `.git` directory. Specstar diffs that tree, enforces directory ownership, and makes the commit itself. When the new blackbox suite fails, Specstar opens a risk-graded spec PR against the original feature branch instead of patching the code in place.

Milestone 1 is the local engine: Git-committed prompts, the four agents, git-less workspaces, a Docker sandbox with the network off, directory ownership, the spec-PR loop, and a daemon on `127.0.0.1:4310`.

## Requirements

- Node.js 22 or newer
- Git, on the machine running Specstar. Agents do not get a git binary in their workspace.
- Docker. Agent commands run in `sandbox/Dockerfile` with `--network none`. Without a daemon, Specstar stops. `--unsafe-local` is the explicit dev/CI escape hatch and prints a warning.
- One of [Claude Code](https://docs.anthropic.com/en/docs/claude-code), [Codex CLI](https://learn.chatgpt.com/docs/non-interactive-mode), or [OpenCode](https://opencode.ai/docs/cli/commands) when you want a live coding agent. The default runner is OpenCode's free model `opencode/big-pickle`, and the scripted runner is the fallback when that binary is missing.

## Quick start

One command path, no API key required. `specstar init` writes:

- four agent prompts in `.specstar/prompts/`
- `.specstar/config.toml` with runner `opencode`, model `opencode/big-pickle`, and `fallback_runner = "scripted"`
- ownership: the implementor may not touch `tests/`, `features/`, or `.specstar/`; the tester may only touch `tests/`
- a sample spec, `features/0001-hello-specstar.md`
- `[remote] transport = "local"` with an empty host

If the `opencode` binary is not on `PATH`, Specstar runs the scripted fallback instead of failing. That fallback turns the feature text into `src/NNNN-feature.txt` and a blackbox check under `tests/`.

```bash
npm install
npm run build
node dist/cli.js init
node dist/cli.js serve
# open http://127.0.0.1:4310 and use Composer, or:
node dist/cli.js feature new greet --title "Greet by name"
node dist/cli.js approve
```

If Docker is not installed, add `--unsafe-local` to `serve`, `feature new`, and `approve`. Specstar prints a warning and runs the agents on this machine. That is the only local path. There is no silent fallback.

## Isolation

Agents never see `.git`. Specstar exports the base commit with `git archive`, runs the agent in that directory, diffs the result, and rejects an ownership violation before it creates a commit. The implementor may not touch `tests/`, `features/`, or `.specstar/`. The tester may only touch `tests/`. Specstar writes the commit and the land trailers.

The container default is `docker run --network none`. Live model calls need `network = "egress"`. Specstar then allows HTTPS only to `egress_hosts`, through a CONNECT proxy on port 443. An empty allowlist is refused. The free OpenCode model uses:

```toml
network = "egress"
egress_hosts = "opencode.ai"
```

Add `api.anthropic.com` or `api.openai.com` only when that agent's runner is Claude or Codex.

`--unsafe-local` skips the container. Use it for dev and CI when Docker is absent. Do not use it on a repository you do not trust.

Switch a role to Claude Code or Codex when you have those CLIs:

```bash
node dist/cli.js agent set implementor --runner claude --model claude-sonnet-4-5
node dist/cli.js agent set tester --runner codex --model gpt-5.4
```

To run a capable agent on another machine, set SSH in `.specstar/config.toml`. Specstar keeps the git clone locally and runs only the coding CLI over SSH, on a host that can see the same clone path:

```toml
[remote]
transport = "ssh"
host = "builder.local"
user = "specstar"
identity = "~/.ssh/specstar_ed25519"
```

The checked-in default is `transport = "local"` and `host = ""`. The example host above is not active until you change those values.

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

Agents run in `sandbox/Dockerfile`. The image does not copy the repository. A run mounts only the exported tree:

```bash
docker run --rm --network none \
  -e SPECSTAR_SANDBOX_PORT=<port> -e PORT=<port> \
  -v <agent-tree>:/work -w /work \
  specstar-sandbox:m1 \
  node .specstar/task/entry.cjs
```

Coding CLIs use the same shape with their own argv. The image is Debian with Git, Python 3, and Node. Install Claude Code, Codex, or OpenCode into a derived image when those runners should execute inside the container. Git in the image is unused by the agent workspace: the mount has no `.git`.

```bash
node dist/cli.js sandbox doctor
node dist/cli.js sandbox probe
node dist/cli.js sandbox probe --unsafe-local
```

`doctor` prints the Dockerfile and the docker argv, including the egress form. `probe` runs a container when Docker is available. Without Docker it exits with an error unless `--unsafe-local` is set.

## Tests

```bash
npm test
```

The tests in `tests/` are blackbox: they create temporary Git repositories and drive the `specstar` CLI and the HTTP daemon. They cover git-less agent trees, directory ownership at diff time, a missing Docker daemon, prompt commits and trailers, a three-feature run with a spec-PR loopback and a `supersedes` change, the SSE lifecycle, and the Docker command line. `tests/manifest.json` is the suite the verifier runs when Specstar is pointed at this repository. The suite passes `--unsafe-local` when this machine has no Docker daemon.

## Layout

- `features/NNNN-slug.md` — feature specs. In-progress specs live on `refs/specstar/feat/<id>` until they land.
- `.specstar/prompts/*.md` — the four agent prompts, committed.
- `.specstar/config.toml` — port, sandbox, auto-merge policy, per-agent model and runner.
- `tests/manifest.json` — blackbox cases. A case belongs to a feature id. The tester may change a case only when the active feature supersedes that id.
- `sandbox/Dockerfile` — the agent image.

## License

Use and contribute only; no forks or selling. See [LICENSE](LICENSE).
