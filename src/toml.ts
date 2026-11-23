export type TomlValue = string | number | boolean | TomlTable;
export interface TomlTable {
  [key: string]: TomlValue;
}

/** Parse the small TOML subset Specstar writes: nested tables, strings, ints, bools. */
export function parseToml(input: string): TomlTable {
  const root: TomlTable = {};
  let current: TomlTable = root;
  const lines = input.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = stripComment(rawLine).trim();
    if (!line) continue;
    const table = /^\[([A-Za-z0-9_.-]+)\]$/.exec(line);
    if (table) {
      current = ensureTable(root, table[1].split("."));
      continue;
    }
    const eq = line.indexOf("=");
    if (eq === -1) {
      throw new Error(`invalid toml line: ${rawLine}`);
    }
    const key = line.slice(0, eq).trim();
    const value = parseValue(line.slice(eq + 1).trim());
    current[key] = value;
  }
  return root;
}

export function stringifyToml(table: TomlTable): string {
  const lines: string[] = [];
  const scalars: Array<[string, TomlValue]> = [];
  const tables: Array<[string, TomlTable]> = [];
  for (const [key, value] of Object.entries(table)) {
    if (isTable(value)) tables.push([key, value]);
    else scalars.push([key, value]);
  }
  for (const [key, value] of scalars) {
    lines.push(`${key} = ${formatValue(value)}`);
  }
  writeTables(lines, "", tables);
  return lines.join("\n").replace(/\n{3,}/g, "\n\n") + "\n";
}

function writeTables(lines: string[], prefix: string, tables: Array<[string, TomlTable]>): void {
  for (const [key, table] of tables) {
    const path = prefix ? `${prefix}.${key}` : key;
    const scalars: Array<[string, TomlValue]> = [];
    const nested: Array<[string, TomlTable]> = [];
    for (const [childKey, value] of Object.entries(table)) {
      if (isTable(value)) nested.push([childKey, value]);
      else scalars.push([childKey, value]);
    }
    if (scalars.length > 0 || nested.length === 0) {
      if (lines.length > 0 && lines[lines.length - 1] !== "") lines.push("");
      lines.push(`[${path}]`);
      for (const [childKey, value] of scalars) {
        lines.push(`${childKey} = ${formatValue(value)}`);
      }
    }
    writeTables(lines, path, nested);
  }
}

function ensureTable(root: TomlTable, parts: string[]): TomlTable {
  let cursor = root;
  for (const part of parts) {
    const existing = cursor[part];
    if (!existing) {
      const next: TomlTable = {};
      cursor[part] = next;
      cursor = next;
    } else if (isTable(existing)) {
      cursor = existing;
    } else {
      throw new Error(`toml key '${part}' is not a table`);
    }
  }
  return cursor;
}

function parseValue(raw: string): TomlValue {
  if (raw === "true") return true;
  if (raw === "false") return false;
  if (/^-?\d+$/.test(raw)) return Number(raw);
  if (raw.startsWith('"')) {
    return JSON.parse(raw);
  }
  throw new Error(`unsupported toml value: ${raw}`);
}

function formatValue(value: TomlValue): string {
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") return String(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  throw new Error("cannot format a table as a scalar");
}

function stripComment(line: string): string {
  let quote = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') quote = !quote;
    if (ch === "#" && !quote) return line.slice(0, i);
  }
  return line;
}

function isTable(value: TomlValue): value is TomlTable {
  return typeof value === "object" && value !== null;
}

export function asTable(value: TomlValue | undefined, label: string): TomlTable {
  if (!value || typeof value !== "object") {
    throw new Error(`expected table '${label}'`);
  }
  return value;
}

export function asString(value: TomlValue | undefined, label: string): string {
  if (typeof value !== "string") throw new Error(`expected string '${label}'`);
  return value;
}

export function asNumber(value: TomlValue | undefined, label: string): number {
  if (typeof value !== "number") throw new Error(`expected number '${label}'`);
  return value;
}

export function asBoolean(value: TomlValue | undefined, label: string): boolean {
  if (typeof value !== "boolean") throw new Error(`expected bool '${label}'`);
  return value;
}
