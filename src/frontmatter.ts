export interface Frontmatter {
  fields: Record<string, string | string[] | number | boolean>;
  body: string;
}

const HEADING = /^##\s+(.+?)\s*$/gm;

export function parseFrontmatter(markdown: string): Frontmatter {
  const text = markdown.replace(/^\uFEFF/, "");
  if (!text.startsWith("---\n") && !text.startsWith("---\r\n")) {
    return { fields: {}, body: text };
  }
  const end = text.indexOf("\n---", 3);
  if (end === -1) return { fields: {}, body: text };
  const block = text.slice(4, end).replace(/\r/g, "");
  const rest = text.slice(end + 4).replace(/^\r?\n/, "");
  const fields: Frontmatter["fields"] = {};
  for (const line of block.split("\n")) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const eq = line.indexOf(":");
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    const raw = line.slice(eq + 1).trim();
    fields[key] = parseScalar(raw);
  }
  return { fields, body: rest };
}

export function serializeFeature(fields: Frontmatter["fields"], body: string): string {
  const lines = ["---"];
  const order = ["id", "slug", "title", "supersedes", "revision", "status"];
  const keys = [...order.filter((key) => key in fields), ...Object.keys(fields).filter((key) => !order.includes(key))];
  for (const key of keys) {
    lines.push(`${key}: ${formatScalar(fields[key])}`);
  }
  lines.push("---", "");
  const trimmed = body.replace(/^\n+/, "");
  return lines.join("\n") + trimmed.replace(/\s*$/, "") + "\n";
}

export function overlayFrontmatter(
  markdown: string,
  patch: Partial<Record<string, string | string[] | number | boolean>>,
): string {
  const parsed = parseFrontmatter(markdown);
  const fields: Frontmatter["fields"] = { ...parsed.fields };
  for (const [key, value] of Object.entries(patch)) {
    if (value !== undefined) fields[key] = value;
  }
  return serializeFeature(fields, parsed.body);
}

export function section(markdown: string, title: string): string | null {
  const parsed = parseFrontmatter(markdown);
  const body = parsed.body;
  const matches = [...body.matchAll(HEADING)];
  const wanted = title.trim().toLowerCase();
  for (let i = 0; i < matches.length; i++) {
    const heading = matches[i][1].trim().toLowerCase();
    if (heading !== wanted) continue;
    const start = (matches[i].index ?? 0) + matches[i][0].length;
    const end = i + 1 < matches.length ? (matches[i + 1].index ?? body.length) : body.length;
    return body.slice(start, end).trim();
  }
  return null;
}

export function listItems(block: string | null): string[] {
  if (!block) return [];
  return block
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith("- "))
    .map((line) => line.slice(2).trim())
    .filter(Boolean);
}

export interface ContractCheck {
  ok: boolean;
  reasons: string[];
}

export function checkFeatureContract(markdown: string): ContractCheck {
  const reasons: string[] = [];
  const parsed = parseFrontmatter(markdown);
  const id = String(parsed.fields.id ?? "");
  const slug = String(parsed.fields.slug ?? "");
  if (!/^\d{4}$/.test(id)) reasons.push("frontmatter id must be a 4-digit feature id");
  if (!slug) reasons.push("frontmatter slug is required");
  const criteria =
    section(markdown, "Success criteria") ?? section(markdown, "Success Criteria");
  const contract =
    section(markdown, "Observable runtime contract") ??
    section(markdown, "Runtime contract");
  if (!criteria || criteria.replace(/\s+/g, " ").trim().length < 20) {
    reasons.push("## Success criteria must state concrete, testable outcomes");
  }
  if (!contract || contract.replace(/\s+/g, " ").trim().length < 20) {
    reasons.push("## Observable runtime contract must describe behavior an outsider can execute");
  } else if (!/`[^`]+`|\b(exit|returns|prints|GET|POST|PUT|DELETE|command|observable)\b/i.test(contract)) {
    reasons.push(
      "the runtime contract must name an observable signal (a command, exit code, return value, or HTTP route)",
    );
  }
  const supersedes = parsed.fields.supersedes;
  if (supersedes !== undefined && !Array.isArray(supersedes)) {
    reasons.push("supersedes must be a list");
  }
  return { ok: reasons.length === 0, reasons };
}

function parseScalar(raw: string): string | string[] | number | boolean {
  if (raw === "[]") return [];
  if (raw.startsWith("[") && raw.endsWith("]")) {
    const inner = raw.slice(1, -1).trim();
    if (!inner) return [];
    return inner.split(",").map((part) => unquote(part.trim())).filter(Boolean);
  }
  if (raw === "true") return true;
  if (raw === "false") return false;
  if (/^-?\d+$/.test(raw)) return Number(raw);
  return unquote(raw);
}

function formatScalar(value: string | string[] | number | boolean | undefined): string {
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    return `[${value.map((item) => JSON.stringify(String(item))).join(", ")}]`;
  }
  if (typeof value === "number") return String(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  return JSON.stringify(String(value ?? ""));
}

function unquote(raw: string): string {
  if ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"))) {
    if (raw.startsWith('"')) {
      try {
        return JSON.parse(raw);
      } catch {
        return raw.slice(1, -1);
      }
    }
    return raw.slice(1, -1);
  }
  return raw;
}
