---
id: "0003"
slug: "spec-pr-loop"
title: "Risk-graded spec PR back to the feature branch"
supersedes: []
revision: 1
---

# Risk-graded spec PR back to the feature branch

## Success criteria

- A feature starts on `refs/specstar/feat/<id>`, branched from `main`.
- Sanity checks that the feature has success criteria and an observable runtime contract. A vague feature stops the run with `sanity_failed`.
- Implementor and tester plan in parallel from blind clones of `main`. Anchor mismatches are visible on the run while it waits at the plan gate.
- After approval, they execute in parallel. The verifier merges the two branches and runs every case in `tests/manifest.json`: the historical cases from `main` and the new cases.
- On failure, Specstar opens `refs/specstar/suggest/<id>/<n>` whose parent is the current feature-branch tip. The spec PR record names that feature ref as its target and a risk of `low`, `medium`, or `high`.
- Merging the spec PR (manually, or automatically when `risk <= auto_merge_max_risk` and the auto-merge count is below `max_auto_rounds`) moves `refs/specstar/feat/<id>` to the suggestion and starts the next cycle.
- On success, `main` gains a merge commit with trailers `Feature`, `Feature-Revision`, `Prompts-Commit`, `Specstar-Run`, `Implementor-Model`, `Tester-Model`, and `Verifier-Result: pass`.

## Observable runtime contract

- `specstar feature new <slug> --json` reports `status: waiting` and an `anchorMismatch` object.
- After a failing suite and an auto-merged low-risk suggestion, `git rev-parse refs/specstar/suggest/<id>/1^` equals the feature tip from before the merge, and `git rev-parse refs/specstar/feat/<id>` equals the suggestion.
- `git log -1 --format=%B` on `main` after a land contains `Verifier-Result: pass`.

## Anchors

- ref:refs/specstar/feat
- ref:refs/specstar/suggest
- gate:plan
- trailer:Verifier-Result
