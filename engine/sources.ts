/**
 * The one owner of data-source identifiers (eng review D8).
 * The DB CHECK constraints, the sim/ adapter registry and the policy schema
 * are all derived from or checked against this list.
 */
export const SOURCES = [
  "bureau",
  "commercial_bureau",
  "aa_statements",
  "epfo_salary",
  "itr",
  "gst",
  "land_records",
  "udyam",
  // The bank's own records (e.g. the customer's FD). No consent needed, but
  // still a traced fetch (eng review D18).
  "bank_internal",
] as const;

export type Source = (typeof SOURCES)[number];

/** Sources that need a customer consent before a fetch. */
export const CONSENTED_SOURCES = SOURCES.filter((s) => s !== "bank_internal");

export const SOURCE_LABELS: Record<Source, string> = {
  bureau: "Credit bureau report",
  commercial_bureau: "Commercial bureau report",
  aa_statements: "Bank statements (Account Aggregator)",
  epfo_salary: "Employment and salary (EPFO)",
  itr: "Income tax returns",
  gst: "GST returns",
  land_records: "Property / land records",
  udyam: "Udyam registration",
  bank_internal: "Bank's own records",
};
