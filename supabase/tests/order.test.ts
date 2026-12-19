import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { failure, openTestDb, rpc, RM, type TestDb } from "./db";
import { ADAPTERS } from "@/sim/adapters";
import { draft, fetchSource, grant, lock, needLineOf, openCase, persona, recordFetchDirect, registerBaseline, runPersona, startSession } from "./flow";

let db: TestDb;
let session: string;
beforeAll(async () => {
  db = await openTestDb();
  await registerBaseline(db);
  session = await startSession(db, RM);
});
afterAll(async () => db.close());

async function draftedCase() {
  const p = persona("p1_salaried_car");
  const caseId = await openCase(db, RM, session, p);
  const req = await draft(db, RM, caseId, p);
  return { p, caseId, req, line: await needLineOf(db, req) };
}

describe("the SOP's order, enforced by the database", () => {
  test("fetching before lock is refused, and the refusal is itself audited", async () => {
    const { p, caseId, line } = await draftedCase();
    const r = await fetchSource(db, RM, line.id, "bureau", null, p);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/^ORDER_VIOLATION: data cannot be fetched before the need is locked/);
    expect(await db.query("select 1 from public.fetches where need_line_id = $1", [line.id])).toHaveLength(0);
    const events = await db.query<{ event_type: string; payload: { source: string } }>(
      "select event_type, payload from public.audit_events where case_id = $1 and event_type = 'order_violation_refused'",
      [caseId],
    );
    expect(events).toHaveLength(1);
    expect(events[0]!.payload.source).toBe("bureau");
  });

  test("a refused fetch never reaches the source", async () => {
    const { p, req, line } = await draftedCase();
    const spy = vi.spyOn(ADAPTERS, "bureau");
    try {
      expect((await fetchSource(db, RM, line.id, "bureau", null, p)).ok).toBe(false); // before lock
      await lock(db, RM, req, p);
      expect((await fetchSource(db, RM, line.id, "bureau", null, p)).ok).toBe(false); // no consent
      expect(spy).not.toHaveBeenCalled();
      const consent = await grant(db, RM, line.id, "bureau");
      expect((await fetchSource(db, RM, line.id, "bureau", consent, p)).ok).toBe(true);
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });

  test("the insert re-checks the order even if the app skips authorisation", async () => {
    const { p, caseId, req } = await draftedCase();
    await lock(db, RM, req, p);
    const line = await needLineOf(db, req);
    const r = await recordFetchDirect(db, RM, line.id, "bureau", null, p);
    expect(r.error).toMatch(/^ORDER_VIOLATION: no consent given for bureau/);
    const events = await db.query("select 1 from public.audit_events where case_id = $1 and event_type = 'order_violation_refused'", [caseId]);
    expect(events).toHaveLength(1);
  });

  test("authorise_fetch is the service role's only, like every write", async () => {
    const { line } = await draftedCase();
    const args = { ...RM, p_need_line: line.id, p_source: "bureau", p_consent: null };
    expect(await failure(rpc(db, "authorise_fetch", args, "anon"))).toMatch(/permission denied/);
    expect(await failure(db.query("select public._fetch_refusal($1, 'bureau', null)", [line.id]))).toMatch(/permission denied/);
  });

  test("a consent asked before lock is refused", async () => {
    const { line } = await draftedCase();
    expect(await failure(grant(db, RM, line.id, "bureau"))).toMatch(/^ORDER_VIOLATION: consent asked before the need was locked/);
  });

  test("only sources the locked need requires can be consented or fetched", async () => {
    const { p, req } = await draftedCase();
    await lock(db, RM, req, p);
    const line = await needLineOf(db, req);
    expect(line.required_sources).toEqual(["bureau", "aa_statements", "epfo_salary"]);
    expect(await failure(grant(db, RM, line.id, "gst"))).toMatch(/ORDER_VIOLATION: gst is not a source the locked need requires/);
  });

  test("no consent, a withdrawn consent, or another need's consent: all refused", async () => {
    const { p, req } = await draftedCase();
    await lock(db, RM, req, p);
    const line = await needLineOf(db, req);
    expect((await fetchSource(db, RM, line.id, "bureau", null, p)).error).toMatch(/no consent given for bureau/);

    const aa = await grant(db, RM, line.id, "aa_statements");
    expect((await fetchSource(db, RM, line.id, "bureau", aa, p)).error).toMatch(/does not cover bureau/);

    const bureau = await grant(db, RM, line.id, "bureau");
    await rpc(db, "withdraw_consent", { ...RM, p_consent: bureau });
    expect((await fetchSource(db, RM, line.id, "bureau", bureau, p)).error).toMatch(/consent for bureau is withdrawn/);

    // a consent given on another case's need line is never stretched
    const other = await draftedCase();
    await lock(db, RM, other.req, other.p);
    const otherLine = await needLineOf(db, other.req);
    const otherConsent = await grant(db, RM, otherLine.id, "epfo_salary");
    expect((await fetchSource(db, RM, line.id, "epfo_salary", otherConsent, p)).error).toMatch(/never stretched/);
  });

  test("the bank's own FD record is read without a consent, and still traced (D18)", async () => {
    const run = await runPersona(db, RM, session, "p6_fd_defaulter");
    const rows = await db.query<{ source: string; consent_id: string | null }>(
      "select source, consent_id from public.fetches where need_line_id = $1 and source = 'bank_internal'",
      [run.line.id],
    );
    expect(rows).toEqual([{ source: "bank_internal", consent_id: null }]);
    const r = await fetchSource(db, RM, run.line.id, "bank_internal", run.consents.bureau!, run.p);
    expect(r.error).toMatch(/bank records are read without a consent/);
  });

  test("need lines are fixed at lock; nothing recorded can be edited", async () => {
    const run = await runPersona(db, RM, session, "p1_salaried_car");
    expect(await failure(rpc(db, "lock_requirement", { ...RM, p_requirement_row: run.req, p_derivations: [] }))).toMatch(
      /only a draft requirement can be locked/,
    );
    // even the database owner meets the row triggers
    expect(await failure(db.query("update public.need_lines set amount = 1 where id = $1", [run.line.id], "postgres"))).toMatch(
      /ORDER_VIOLATION: need lines are fixed/,
    );
    expect(
      await failure(db.query("update public.decisions set outcome = 'decline' where id = $1", [run.decision_id], "postgres")),
    ).toMatch(/IMMUTABLE/);
    expect(await failure(db.query("delete from public.fetches where need_line_id = $1", [run.line.id], "postgres"))).toMatch(
      /IMMUTABLE/,
    );
    expect(
      await failure(db.query("update public.requirements set channel = 'app' where id = $1", [run.req], "postgres")),
    ).toMatch(/IMMUTABLE: a requirement version cannot be edited/);
  });

  test("a failure part-way through a function leaves no rows", async () => {
    const run = await runPersona(db, RM, session, "p2_salaried_home");
    const before = await db.query("select id from public.insight_sheets where need_line_id = $1", [run.line.id]);
    const bad = { ...run.decision, outcome: "offer", offered: null };
    const err = await failure(
      rpc(db, "record_evaluation", {
        ...RM,
        p_need_line: run.line.id,
        p_policy_version: "v1",
        p_engine_version: "test",
        p_as_of: new Date().toISOString(),
        p_insight_sheet: {},
        p_fetch_ids: [],
        p_decision: bad,
        p_rerun_of: null,
      }),
    );
    expect(err).toMatch(/violates check constraint/);
    const after = await db.query("select id from public.insight_sheets where need_line_id = $1", [run.line.id]);
    expect(after).toHaveLength(before.length);
  });
});
