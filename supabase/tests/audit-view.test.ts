import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { openTestDb, rpc, RM, SEEDER, type TestDb } from "./db";
import { persona, registerBaseline, runPersona, startSession } from "./flow";
import { loadAuditView, parseChainCheck, summarizePayload } from "@/lib/server/audit-view";
import { runWhatIf } from "@/lib/server/decide-view";
import { loadOfferView, requestOverride } from "@/lib/server/offer-view";
import type { Actor } from "@/lib/server/db";

const CO: Actor = { p_actor: "22222222-2222-4222-8222-222222222222", p_role: "credit_officer" };

let db: TestDb;
let session: string;
beforeAll(async () => {
  db = await openTestDb();
  await registerBaseline(db);
  session = await startSession(db, SEEDER);
});
afterAll(async () => db.close());

async function view(caseId: string) {
  const v = await loadAuditView(db, caseId);
  if (!v) throw new Error("no audit view");
  return v;
}

describe("audit viewer read model (design screen 7)", () => {
  test("a persona run: its events in chain order, with the run's own events, and the chain verifies", async () => {
    const { caseId, decision_id } = await runPersona(db, RM, session, "p1_salaried_car");
    const v = await view(caseId);
    expect(v.title).toBe(persona("p1_salaried_car").title);

    const positions = v.events.map((e) => e.chainPos);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    expect(new Set(positions).size).toBe(positions.length);

    expect(v.events.map((e) => e.eventType)).toEqual([
      "demo_session_started",
      "case_opened",
      "requirement_drafted",
      "verbatim_text_stored",
      "need_line_recorded",
      "requirement_locked",
      "kyc_checked",
      "consent_granted",
      "data_fetched",
      "consent_granted",
      "data_fetched",
      "consent_granted",
      "data_fetched",
      "insights_computed",
      "decision_recorded",
      "case_decided",
    ]);
    expect(v.events[0]).toMatchObject({ scope: "run", chainPos: 1, roleLabel: "Seeder (system)", actor: "system:seeder" });
    expect(v.events.slice(1).every((e) => e.scope === "case" && e.actor === RM.p_actor && e.roleLabel === "Relationship manager")).toBe(true);
    expect(v.caseEventCount).toBe(15);

    // Hash prefixes are the stored row hashes.
    const stored = await db.query<{ chain_pos: string | number; row_hash: string }>(
      "select chain_pos, row_hash from public.audit_events where demo_session_id = $1",
      [session],
    );
    const byPos = new Map(stored.map((r) => [Number(r.chain_pos), r.row_hash]));
    for (const e of v.events) {
      expect(e.hashPrefix).toMatch(/^[0-9a-f]{12}$/);
      expect(byPos.get(e.chainPos)!.startsWith(e.hashPrefix)).toBe(true);
    }

    const decided = v.events.find((e) => e.eventType === "decision_recorded")!;
    expect(decided.summary).toContain("Baseline");
    expect(decided.summary).toContain("Car loan ₹6,00,000");
    expect(decided.summary).toContain("policy v1");
    expect(decision_id).toBeTruthy();
    expect(v.events.find((e) => e.eventType === "data_fetched")!.summary).toMatch(/line 1/);

    expect(v.check).toEqual({ status: "ok", chainLength: stored.length, message: "ok" });
    expect(v.policies).toEqual([
      expect.objectContaining({ version: "v1", policyKind: "baseline", decisions: 1, lineNos: [1], basedOn: null, changes: [] }),
    ]);
  });

  test("another case's events stay out; positions skip where it wrote", async () => {
    const a = await runPersona(db, RM, session, "p2_salaried_home");
    const b = await runPersona(db, RM, session, "p5_maker_machine");
    const va = await view(a.caseId);
    const caseOf = await db.query<{ chain_pos: string | number; case_id: string | null }>(
      "select chain_pos, case_id from public.audit_events where demo_session_id = $1",
      [session],
    );
    const owner = new Map(caseOf.map((r) => [Number(r.chain_pos), r.case_id]));
    for (const e of va.events) expect(owner.get(e.chainPos)).toBe(e.scope === "run" ? null : a.caseId);
    expect(va.events.some((e) => owner.get(e.chainPos) === b.caseId)).toBe(false);
    expect(va.events[1]!.chainPos).toBeGreaterThan(2); // the first case's events came before
    expect(va.check.status).toBe("ok");
  });

  test("a what-if adds its own policy version, listed after the baseline with the changed threshold", async () => {
    const { caseId, line } = await runPersona(db, RM, session, "p1_salaried_car");
    const w = await runWhatIf(db, RM, caseId, line.id, { "T-FOIR-B2": 0.35 });
    const v = await view(caseId);
    expect(v.policies.map((p) => [p.version, p.policyKind])).toEqual([
      ["v1", "baseline"],
      [w.policyVersion, "what_if"],
    ]);
    expect(v.policies[1]).toMatchObject({ basedOn: "v1", decisions: 1, changes: [{ id: "T-FOIR-B2", from: 0.5, to: 0.35 }] });
    expect(v.events.map((e) => e.eventType).slice(-3)).toEqual(["policy_what_if_created", "insights_computed", "decision_recorded"]);
    expect(v.events.at(-1)!.summary).toMatch(/^What-if re-run/);
    expect(v.check.status).toBe("ok");
  });

  test("persona 3: override and resolution notes, and the customer's words, appear only as hash prefixes", async () => {
    const note = "ITR shows consulting income not in the bank feed";
    const resolution = "ITR verified against Form 26AS by credit";
    const { p, caseId } = await runPersona(db, RM, session, "p3_professional_lap");
    const offer = await loadOfferView(db, caseId);
    if (offer?.kind !== "ok") throw new Error("not decided");
    const d = offer.line.dc.decisionId;
    const r = (await requestOverride(db, RM, caseId, d, "raise_risk", "lap", "income_not_captured", note)) as { override_id: string };
    await rpc(db, "resolve_override", { ...CO, p_override: r.override_id, p_approve: true, p_note: resolution });

    const v = await view(caseId);
    const requested = v.events.find((e) => e.eventType === "override_requested")!;
    const approved = v.events.find((e) => e.eventType === "override_approved")!;
    expect(requested.summary).toContain("Raise risk");
    expect(requested.summary).toContain("Documented income the sources did not capture");
    expect(requested.summary).toMatch(/note sha256 [0-9a-f]{12}(?![0-9a-f])/);
    expect(approved).toMatchObject({ roleLabel: "Credit officer", actor: CO.p_actor });

    const shown = JSON.stringify(v);
    for (const secret of [note, resolution, p.says, "consulting income", "Form 26AS"]) expect(shown).not.toContain(secret);
    // Nothing longer than a prefix of any hash on the chain is shown either.
    expect(shown).not.toMatch(/[0-9a-f]{13,}/);
    expect(v.check.status).toBe("ok");
  });

  test("moving the demo clock shows as a run event", async () => {
    const { caseId } = await runPersona(db, RM, session, "p4_trader_wc");
    await rpc(db, "advance_demo_clock", { ...RM, p_session: session, p_days: 5 });
    const v = await view(caseId);
    const last = v.events.at(-1)!;
    expect(last).toMatchObject({ scope: "run", eventType: "demo_session_updated", summary: "Demo clock set to 5 days ahead" });
    expect(v.check.status).toBe("ok");
  });

  test("a bad id, an unknown case, or a case from another demo run is not shown", async () => {
    const { caseId } = await runPersona(db, RM, session, "p1_salaried_car");
    expect(await loadAuditView(db, "not-a-uuid")).toBeNull();
    expect(await loadAuditView(db, "00000000-0000-4000-8000-000000000000")).toBeNull();
    expect(await loadAuditView(db, caseId)).not.toBeNull();

    // A newer run becomes the current one; the old run's case is out of scope.
    const next = await startSession(db, SEEDER, "next run");
    expect(await loadAuditView(db, caseId)).toBeNull();
    const { caseId: fresh } = await runPersona(db, RM, next, "p1_salaried_car");
    expect((await view(fresh)).events[0]).toMatchObject({ chainPos: 1, eventType: "demo_session_started" });

    // Archived runs are never current, even if they are the newest.
    await rpc(db, "archive_demo_session", { ...SEEDER, p_session: next });
    expect(await loadAuditView(db, fresh)).toBeNull();
  });
});

describe("summaries and verification text", () => {
  test("verify_audit_chain's results map to a position", () => {
    expect(parseChainCheck("ok", 9)).toEqual({ status: "ok", chainLength: 9, message: "ok" });
    expect(parseChainCheck("broken at chain_pos 4: row_hash does not match its contents", 9)).toMatchObject({ status: "broken", position: 4 });
    expect(parseChainCheck("head mismatch: chain ends at 7 but the session head is 9", 9)).toMatchObject({ status: "broken", position: 8 });
    expect(parseChainCheck("unknown session", 0)).toMatchObject({ status: "broken", position: null });
  });

  test("unknown event types list field names only", () => {
    expect(summarizePayload("something_new", { secret_text: "do not show", b: 1 })).toBe("Fields: b, secret_text");
  });

  test("hash-only fields are cut to a prefix", () => {
    const h = "a".repeat(64);
    expect(summarizePayload("verbatim_text_stored", { verbatim_sha256: h })).toBe(`Kept off the chain; sha256 ${"a".repeat(12)}`);
    expect(summarizePayload("thirty_day_check_done", { understood: true, matches_need: false, note_sha256: h })).toBe(
      `Understood: yes · still serves the need: no · note sha256 ${"a".repeat(12)}`,
    );
  });
});
