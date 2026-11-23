---
id: "0001"
slug: "init-and-prompts"
title: "Initialize a repo and commit its prompts"
supersedes: []
revision: 1
---

# Initialize a repo and commit its prompts

## Success criteria

- `specstar init` creates `.specstar/config.toml` and the four prompt files `.specstar/prompts/{sanity,implementor,tester,verifier}.md`.
- Those files land in one Git commit whose subject is `specstar: initialize prompts and config`.
- `specstar agent prompt <agent> --text ...` writes only that agent's prompt file and creates a new commit.
- A later land commit records that prompt commit as `Prompts-Commit`.

## Observable runtime contract

- After `specstar init` in an empty directory, `git show --name-only --pretty=format: HEAD` lists the config and the four prompt files.
- `specstar agent prompt tester --text "replacement\n"` exits 0, and `git show --name-only --pretty=format: HEAD` lists only `.specstar/prompts/tester.md`.
- The merge commit that lands a feature contains a `Prompts-Commit:` trailer equal to `git log -1 --format=%H -- .specstar/prompts`.

## Anchors

- cmd:specstar init
- cmd:specstar agent prompt
- trailer:Prompts-Commit
