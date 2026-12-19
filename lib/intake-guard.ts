/**
 * Checks on the customer's words before they leave the browser or reach the
 * AI (design D9, D20). Shared by the intake screen (instant feedback) and the
 * server actions (the check that counts).
 */
export const VERBATIM_MAX = 1000;

const PATTERNS: { kind: string; re: RegExp }[] = [
  { kind: "PAN", re: /\b[A-Za-z]{5}\d{4}[A-Za-z]\b/ },
  { kind: "Aadhaar number", re: /(?<!\d)\d{4}[\s-]?\d{4}[\s-]?\d{4}(?!\d)/ },
  { kind: "mobile number", re: /(?<![\d+])(?:\+?91[\s-]?|0)?[6-9]\d{4}[\s-]?\d{5}(?!\d)/ },
];

/** The kinds of personal identifier the text appears to contain, if any. */
export function personalIdKinds(text: string): string[] {
  return PATTERNS.filter((p) => p.re.test(text)).map((p) => p.kind);
}

export type VerbatimProblem = { kind: "empty" } | { kind: "too_long"; length: number } | { kind: "personal_id"; ids: string[] };

export function verbatimProblem(text: string): VerbatimProblem | null {
  if (text.trim().length === 0) return { kind: "empty" };
  if (text.length > VERBATIM_MAX) return { kind: "too_long", length: text.length };
  const ids = personalIdKinds(text);
  if (ids.length) return { kind: "personal_id", ids };
  return null;
}

export function describeProblem(p: VerbatimProblem): string {
  switch (p.kind) {
    case "empty":
      return "Type what the customer said first.";
    case "too_long":
      return `That is ${p.length} characters; the limit is ${VERBATIM_MAX}.`;
    case "personal_id":
      return `This looks like it contains a ${p.ids.join(" and a ")}. Remove it: identifiers are never sent to the AI or saved with the customer's words. Use synthetic data only.`;
  }
}
