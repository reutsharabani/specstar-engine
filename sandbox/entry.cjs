"use strict";

/**
 * Sandbox entry for the scripted runner.
 * Copied into the blind clone at `.specstar/task/entry.cjs` and executed
 * with cwd = the clone (locally or inside the sandbox container).
 * Stdout is a single JSON object. Diagnostics go to stderr.
 */

const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

function fail(message) {
  process.stderr.write(message + "\n");
  process.exit(1);
}

const port = process.env.SPECSTAR_SANDBOX_PORT;
if (!port) {
  fail("SPECSTAR_SANDBOX_PORT is not set. The sandbox must inject a unique port.");
}

const actionPath = path.resolve(".specstar/task/action.json");
if (!fs.existsSync(actionPath)) {
  fail("missing .specstar/task/action.json");
}

const action = JSON.parse(fs.readFileSync(actionPath, "utf8"));
const files = Array.isArray(action.files) ? action.files : [];

for (const file of files) {
  if (!file || typeof file.path !== "string" || file.path.length === 0) {
    fail("scripted action file is missing a path");
  }
  if (path.isAbsolute(file.path) || file.path.split(/[\\/]/).includes("..")) {
    fail(`refusing to write path outside the clone: ${file.path}`);
  }
  const dest = path.resolve(file.path);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, String(file.contents ?? ""), "utf8");
  if (file.mode) {
    fs.chmodSync(dest, parseInt(String(file.mode), 8));
  }
}

let committed = false;
if (action.commit) {
  if (files.length === 0) {
    fail("scripted execute action asked to commit but listed no files");
  }
  git(["add", "--", ...files.map((file) => file.path)]);
  const message = String(action.commitMessage || "specstar: scripted changes");
  git(["commit", "-m", message]);
  committed = true;
}

const result = {
  ok: action.ok !== false,
  summary: String(action.summary || ""),
  anchors: Array.isArray(action.anchors) ? action.anchors : [],
  risk: action.risk,
  specSuggestion: action.specSuggestion,
  sandboxPort: String(port),
  committed,
};

process.stdout.write(JSON.stringify(result));

function git(args) {
  execFileSync(
    "git",
    [
      "-c",
      "user.name=Specstar",
      "-c",
      "user.email=specstar@localhost",
      "-c",
      "commit.gpgsign=false",
      "-c",
      "safe.directory=*",
      ...args,
    ],
    {
      cwd: process.cwd(),
      stdio: ["ignore", "pipe", "pipe"],
      env: process.env,
    },
  );
}
