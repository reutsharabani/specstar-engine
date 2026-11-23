export const VIEWS = ["Pipeline", "Features", "Spec PRs", "Agents", "Sandbox"] as const;
export type ViewName = (typeof VIEWS)[number];

export function colorEnabled(stream: NodeJS.WriteStream = process.stdout): boolean {
  if (process.env.NO_COLOR !== undefined && process.env.NO_COLOR !== "") return false;
  if (process.env.NO_COLOR === "") return false;
  if (process.env.SPECSTAR_FORCE_COLOR === "1") return true;
  return Boolean(stream.isTTY);
}

export function paint(text: string, code: string, enabled = colorEnabled()): string {
  if (!enabled || !text) return text;
  return `\x1b[${code}m${text}\x1b[0m`;
}

export function visibleLength(text: string): number {
  return text.replace(/\x1b\[[0-9;]*m/g, "").length;
}

export function pad(text: string, width: number): string {
  const gap = width - visibleLength(text);
  return gap > 0 ? text + " ".repeat(gap) : text;
}

export function clip(text: string, width: number): string {
  const plain = text.replace(/\x1b\[[0-9;]*m/g, "");
  if (plain.length <= width) return text;
  if (width <= 1) return plain.slice(0, width);
  return `${plain.slice(0, Math.max(0, width - 1))}…`;
}

export function rule(char: string, width: number): string {
  return char.repeat(Math.max(0, width));
}

export function boxLine(left: string, mid: string, right: string, width: number): string {
  return left + mid.repeat(Math.max(0, width - 2)) + right;
}

export function row(content: string, width: number, enabled = colorEnabled()): string {
  const inner = width - 4;
  const text = clip(content, Math.max(0, inner));
  return `${paint("│", "2", enabled)} ${pad(text, Math.max(0, inner))} ${paint("│", "2", enabled)}`;
}

export function frame(title: string, lines: string[], width: number, enabled = colorEnabled()): string[] {
  const inner = Math.max(20, width);
  const label = title ? ` ${title} ` : "";
  const topMid = boxLine("┌", "─", "┐", inner);
  const top = label
    ? `${paint("┌", "2", enabled)}${paint(label, "1", enabled)}${paint(rule("─", Math.max(0, inner - 2 - visibleLength(label))), "2", enabled)}${paint("┐", "2", enabled)}`
    : paint(topMid, "2", enabled);
  const body = lines.map((line) => row(line, inner, enabled));
  const bottom = paint(boxLine("└", "─", "┘", inner), "2", enabled);
  return [top, ...body, bottom];
}

export function badge(label: string, tone: "pass" | "warn" | "fail" | "info" | "muted", enabled = colorEnabled()): string {
  const code = tone === "pass" ? "32" : tone === "warn" ? "33" : tone === "fail" ? "31" : tone === "info" ? "36" : "2";
  return paint(`[${label}]`, code, enabled);
}

export function riskTone(risk: string): "pass" | "warn" | "fail" | "muted" {
  if (risk === "low") return "pass";
  if (risk === "medium") return "warn";
  if (risk === "high") return "fail";
  return "muted";
}

export function termSize(): { width: number; height: number } {
  const width = Number(process.env.COLUMNS) || process.stdout.columns || 100;
  const height = Number(process.env.LINES) || process.stdout.rows || 36;
  return { width: Math.max(40, width), height: Math.max(16, height) };
}
