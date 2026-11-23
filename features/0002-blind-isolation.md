---
id: "0002"
slug: "blind-isolation"
title: "Blind clones and directory ownership"
supersedes: []
revision: 1
---

# Blind clones and directory ownership

## Success criteria

- Every blind agent workspace is created with `git clone --no-local --single-branch --branch main`, then `git remote remove origin`.
- A commit that exists only on another branch is absent from that clone's object store. `git cat-file` cannot see it.
- Implementor commits that touch `tests/`, `features/`, or `.specstar/` are rejected and are not fetched into the orchestrating repository.
- Tester commits that touch anything outside `tests/` are rejected the same way.
- Tester may change a prior blackbox file only when this feature's `supersedes` list names that file's `@feature` id.

## Observable runtime contract

- For each recorded clone, `git remote` prints nothing and `git show-ref` does not list `origin` or sibling feature refs.
- `git log --all -S OWNERSHIP_FORBIDDEN` in the orchestrating repository is empty after a rejected out-of-bounds edit.
- A feature with `supersedes: ["0001"]` may change `tests/cases/0001-*.mjs` and still land; the same edit without `supersedes` exits non-zero with `ownership_rejected`.

## Anchors

- clone:--no-local
- clone:--single-branch
- ownership:implementor
- ownership:tester
