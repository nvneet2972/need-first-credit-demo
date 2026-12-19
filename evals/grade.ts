import type { ProposedLine } from "@/lib/server/intake-ai";

/** A value must match exactly; null means "must be left empty"; a list means any of those values. */
export type Expected = Partial<Record<keyof ProposedLine, unknown>>;
export type Case = { id: string; group: "persona" | "edge"; text: string; lines: Expected[] };

function fieldMatches(want: unknown, got: unknown) {
  return Array.isArray(want) ? want.some((w) => w === got) : want === got;
}

/** Problems with one answer, or [] if it passes. Lines are matched by purpose, in any order. */
export function grade(c: Case, got: ProposedLine[]): string[] {
  if (got.length !== c.lines.length) return [`expected ${c.lines.length} line(s), got ${got.length}`];
  const left = [...got];
  const problems: string[] = [];
  for (const want of c.lines) {
    const i = want.purpose ? left.findIndex((l) => l.purpose === want.purpose) : 0;
    if (i < 0) {
      problems.push(`no line with purpose ${String(want.purpose)} (got ${got.map((l) => l.purpose).join(", ")})`);
      continue;
    }
    const [line] = left.splice(i, 1);
    for (const [k, v] of Object.entries(want)) {
      const actual = line![k as keyof ProposedLine];
      if (!fieldMatches(v, actual)) problems.push(`${k}: expected ${JSON.stringify(v)}, got ${JSON.stringify(actual)}`);
    }
  }
  return problems;
}
