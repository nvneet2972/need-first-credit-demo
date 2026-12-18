/** Date helpers. The engine never reads the clock; everything is relative to asOf (D17). */

export function ymd(iso: string): { y: number; m: number; d: number } {
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  return { y: y ?? 0, m: m ?? 1, d: d ?? 1 };
}

/** Whole years between a date of birth and asOf. */
export function ageOn(dob: string, asOf: string): number {
  const b = ymd(dob);
  const a = ymd(asOf);
  let age = a.y - b.y;
  if (a.m < b.m || (a.m === b.m && a.d < b.d)) age -= 1;
  return age;
}

/** "YYYY-MM" of asOf. */
export function monthOf(asOf: string): string {
  return asOf.slice(0, 7);
}

export function daysBetween(fromIso: string, toIso: string): number {
  return (Date.parse(toIso) - Date.parse(fromIso)) / 86_400_000;
}

/** Whole months from asOf until a date (0 if already past). */
export function monthsUntil(asOf: string, dateIso: string): number {
  const a = ymd(asOf);
  const b = ymd(dateIso);
  let months = (b.y - a.y) * 12 + (b.m - a.m);
  if (b.d < a.d) months -= 1;
  return Math.max(0, months);
}
