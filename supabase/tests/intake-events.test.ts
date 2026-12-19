import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { failure, openTestDb, rpc, RM, type TestDb } from "./db";
import { openCase, persona, registerBaseline, startSession } from "./flow";

let db: TestDb;
let caseId: string;
beforeAll(async () => {
  db = await openTestDb();
  await registerBaseline(db);
  const session = await startSession(db, RM);
  caseId = await openCase(db, RM, session, persona("p1_salaried_car"));
});
afterAll(async () => db.close());

const event = (p_event: string, p_details: Record<string, unknown>) => ({ ...RM, p_case: caseId, p_event, p_details });

describe("record_intake_event: the AI step on the audit chain", () => {
  test("keeps only the whitelisted details, never the customer's words", async () => {
    await rpc(
      db,
      "record_intake_event",
      event("ai_intake_proposed", {
        model: "claude-opus-5-5",
        prompt_version: "intake-v1",
        latency_ms: 1234,
        line_count: 2,
        verbatim: "I need 6 lakh for a car",
        pan: "ABCDE1234F",
      }),
    );
    const rows = await db.query<{ payload: Record<string, unknown> }>(
      "select payload from public.audit_events where case_id = $1 and event_type = 'ai_intake_proposed'",
      [caseId],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.payload).toEqual({ model: "claude-opus-5-5", prompt_version: "intake-v1", latency_ms: 1234, line_count: 2 });
  });

  test("records a fallback with its reason", async () => {
    await rpc(db, "record_intake_event", event("ai_intake_fallback", { reason: "timeout", latency_ms: 10000 }));
    const rows = await db.query<{ payload: Record<string, unknown> }>(
      "select payload from public.audit_events where case_id = $1 and event_type = 'ai_intake_fallback'",
      [caseId],
    );
    expect(rows.at(-1)!.payload).toEqual({ reason: "timeout", latency_ms: 10000 });
  });

  test("refuses any other event type", async () => {
    expect(await failure(rpc(db, "record_intake_event", event("decision_recorded", {})))).not.toBeNull();
    expect(await db.query("select 1 from public.audit_events where case_id = $1 and event_type = 'decision_recorded'", [caseId])).toHaveLength(0);
  });

  test("refuses an unknown case", async () => {
    expect(await failure(rpc(db, "record_intake_event", { ...event("ai_intake_fallback", {}), p_case: crypto.randomUUID() }))).not.toBeNull();
  });

  test.each(["anon", "authenticated"] as const)("%s cannot call it", async (role) => {
    expect(await failure(rpc(db, "record_intake_event", event("ai_intake_fallback", { reason: "timeout" }), role))).toMatch(/permission denied/);
  });
});
