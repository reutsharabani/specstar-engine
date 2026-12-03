import { mkdir, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { AGENT_NAMES, type Config } from "./config.js";
import {
  listItems,
  overlayFrontmatter,
  parseFrontmatter,
  section,
  serializeFeature,
} from "./frontmatter.js";
import { git, headSha, listRefs, showFile, updateRef, worktreeAdd, worktreeRemove } from "./git.js";
import { assertSlug, padId, shortId, SpecstarError } from "./util.js";

export interface FeatureDoc {
  id: string;
  slug: string;
  title: string;
  revision: number;
  supersedes: string[];
  rewrite?: "modify" | "off";
  path: string;
  ref: string;
  sha: string;
  markdown: string;
}

export function featureRef(id: string): string {
  return `refs/specstar/feat/${id}`;
}

export function featureFileName(id: string, slug: string): string {
  return `features/${id}-${slug}.md`;
}

export async function createFeature(
  repo: string,
  input: { slug: string; title?: string; body?: string; supersedes?: string[]; rewrite?: "modify" | "off" },
): Promise<FeatureDoc> {
  assertSlug(input.slug);
  const id = await nextFeatureId(repo);
  const title = input.title?.trim() || titleFromBody(input.body) || input.slug;
  const supersedes = (input.supersedes ?? supersedesFromBody(input.body) ?? []).map(String);
  const path = featureFileName(id, input.slug);
  const body = bodyWithoutFrontmatter(input.body, title);
  const markdown = serializeFeature(
    {
      id,
      slug: input.slug,
      title,
      supersedes,
      revision: 1,
      ...(input.rewrite ? { rewrite: input.rewrite } : {}),
    },
    body,
  );
  const sha = await commitFileOnRef(
    repo,
    featureRef(id),
    null,
    path,
    markdown,
    `specstar: add feature ${id} ${input.slug}\n\nFeature: ${id}\n`,
  );
  return readFeature(repo, id, sha, path, markdown);
}

export async function loadFeature(repo: string, id: string): Promise<FeatureDoc> {
  const ref = featureRef(id);
  const sha = (await git(repo, ["rev-parse", ref])).stdout.trim();
  const listed = await git(repo, ["ls-tree", "-r", "--name-only", ref]);
  const path = listed.stdout
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.startsWith(`features/${id}-`) && line.endsWith(".md"));
  if (!path) {
    throw new SpecstarError(`feature ${id} has no features/*.md file`, "feature_missing");
  }
  const markdown = await showFile(repo, ref, path);
  if (markdown === null) {
    throw new SpecstarError(`cannot read ${path} from ${ref}`, "feature_missing");
  }
  return readFeature(repo, id, sha, path, markdown);
}

export async function commitFeatureRevision(
  repo: string,
  previous: FeatureDoc,
  markdown: string,
  message: string,
): Promise<{ sha: string; markdown: string }> {
  const normalized = overlayFrontmatter(markdown, {
    id: previous.id,
    slug: previous.slug,
    revision: previous.revision + 1,
  });
  const sha = await commitFileOnRef(repo, previous.ref, previous.sha, previous.path, normalized, message);
  return { sha, markdown: normalized };
}

export async function commitFileOnRef(
  repo: string,
  ref: string,
  parentSha: string | null,
  path: string,
  contents: string,
  message: string,
): Promise<string> {
  const base = parentSha ?? (await headSha(repo));
  if (!base) {
    throw new SpecstarError("repository has no commits yet. Run specstar init.", "no_base");
  }
  const dest = join(repo, ".specstar", "work", `edit-${shortId()}`);
  await mkdir(join(repo, ".specstar", "work"), { recursive: true });
  await worktreeAdd(repo, dest, base);
  try {
    const { writeFile, mkdir: mk } = await import("node:fs/promises");
    await mk(join(dest, dirnamePosix(path)), { recursive: true });
    await writeFile(join(dest, path), contents);
    await git(dest, ["add", "--", path]);
    await git(dest, ["commit", "-m", message]);
    const sha = (await headSha(dest))!;
    await updateRef(repo, ref, sha);
    return sha;
  } finally {
    await worktreeRemove(repo, dest);
    await rm(dest, { recursive: true, force: true });
  }
}

export function featureAnchors(markdown: string): string[] {
  return listItems(section(markdown, "Anchors")).map(normalizeAnchor);
}

export function normalizeAnchor(value: string): string {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

export interface AnchorReport {
  match: boolean;
  implementor: string[];
  tester: string[];
  onlyImplementor: string[];
  onlyTester: string[];
  missingFromImplementor: string[];
  missingFromTester: string[];
}

export function compareAnchors(
  featureMarkdown: string,
  implementor: string[],
  tester: string[],
): AnchorReport {
  const left = [...new Set(implementor.map(normalizeAnchor))];
  const right = [...new Set(tester.map(normalizeAnchor))];
  const required = featureAnchors(featureMarkdown);
  const onlyImplementor = left.filter((anchor) => !right.includes(anchor));
  const onlyTester = right.filter((anchor) => !left.includes(anchor));
  const missingFromImplementor = required.filter((anchor) => !left.includes(anchor));
  const missingFromTester = required.filter((anchor) => !right.includes(anchor));
  const match =
    onlyImplementor.length === 0 &&
    onlyTester.length === 0 &&
    missingFromImplementor.length === 0 &&
    missingFromTester.length === 0;
  return {
    match,
    implementor: left,
    tester: right,
    onlyImplementor,
    onlyTester,
    missingFromImplementor,
    missingFromTester,
  };
}

async function nextFeatureId(repo: string): Promise<string> {
  const ids = new Set<number>();
  try {
    const entries = await readdir(join(repo, "features"));
    for (const entry of entries) {
      const match = /^(\d{4})-/.exec(entry);
      if (match) ids.add(Number(match[1]));
    }
  } catch {
    // no features directory yet
  }
  const refs = await listRefs(repo, "refs/specstar/feat");
  for (const ref of refs) {
    const match = /(\d{4})$/.exec(ref.ref);
    if (match) ids.add(Number(match[1]));
  }
  const next = ids.size === 0 ? 1 : Math.max(...ids) + 1;
  return padId(next);
}

function dirnamePosix(file: string): string {
  const index = file.lastIndexOf("/");
  return index === -1 ? "." : file.slice(0, index);
}

function readFeature(repo: string, id: string, sha: string, path: string, markdown: string): FeatureDoc {
  void repo;
  const parsed = parseFrontmatter(markdown);
  const supersedesRaw = parsed.fields.supersedes;
  const supersedes = Array.isArray(supersedesRaw) ? supersedesRaw.map(String) : [];
  const revisionValue = parsed.fields.revision;
  const revision = typeof revisionValue === "number" ? revisionValue : Number(revisionValue ?? 1);
  return {
    id,
    slug: String(parsed.fields.slug ?? ""),
    title: String(parsed.fields.title ?? parsed.fields.slug ?? id),
    revision: Number.isFinite(revision) ? revision : 1,
    supersedes,
    rewrite: parsed.fields.rewrite === "off" || parsed.fields.rewrite === "modify" ? parsed.fields.rewrite : undefined,
    path,
    ref: featureRef(id),
    sha,
    markdown,
  };
}

function titleFromBody(body: string | undefined): string | null {
  if (!body) return null;
  const parsed = parseFrontmatter(body);
  if (typeof parsed.fields.title === "string" && parsed.fields.title) return parsed.fields.title;
  return null;
}

function supersedesFromBody(body: string | undefined): string[] | null {
  if (!body) return null;
  const parsed = parseFrontmatter(body);
  if (Array.isArray(parsed.fields.supersedes)) return parsed.fields.supersedes.map(String);
  return null;
}

function bodyWithoutFrontmatter(body: string | undefined, title: string): string {
  const template = `# ${title}

## Success criteria

- Describe the outcome a reviewer can check without reading the implementation.

## Observable runtime contract

- Name the command, function, or route, and the exact output or status it produces.

## Anchors

- name:observable-anchor
`;
  if (!body || !body.trim()) return template;
  const parsed = parseFrontmatter(body);
  const content = parsed.body.trim();
  if (!content) return template;
  return content + "\n";
}

export function agentPromptPath(config: Config, agent: (typeof AGENT_NAMES)[number]): string {
  return config.agents[agent].prompt;
}

export function rawFeaturePath(id: string, slug: string): string {
  return `features/raw/${id}-${slug}.raw.md`;
}

export function rawRef(id: string): string {
  return `refs/specstar/raw/${id}`;
}
