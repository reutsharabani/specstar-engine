---
id: "0005"
slug: "about"
title: "Show the milestone and prompts commit"
supersedes: []
revision: 1
---
# Show the milestone and prompts commit

## Success criteria

- `specstar about` prints `Milestone: 1`.
- The same command prints each agent's runner and model, the sandbox mode, and the current prompts commit.
- `node tests/about.test.mjs` exits 0 after the project has been built.

## Observable runtime contract

- Command `node dist/cli.js about` exits 0.
- Its stdout contains the line `Milestone: 1` and a `Prompts-Commit:` line whose value is a 40-character Git sha.
- Blackbox case `0005-about` exits 0, and historical case `m1-suite` still exits 0.

## Anchors

- cmd:specstar about
- text:Milestone: 1
