export const SAMPLE_FEATURE_PATH = "features/0001-hello-specstar.md";

export const SAMPLE_FEATURE = `---
id: "0001"
slug: "hello-specstar"
title: "Hello from Specstar"
supersedes: []
revision: 1
---

# Hello from Specstar

## Success criteria

- \`src/0001-feature.txt\` exists and contains the feature id \`0001\`.
- The blackbox case \`0001-hello\` exits 0.

## Observable runtime contract

- Command \`sh tests/cases/0001-hello.sh\` exits 0.
- That script checks \`src/0001-feature.txt\` for the id \`0001\`.

## Anchors

- file:src/0001-feature.txt
- cmd:sh tests/cases/0001-hello.sh
`;
