# TODOS

## Pilot

### Anchor the audit-chain head outside the database

**What:** On a schedule, publish each demo session's `chain_head_pos` and `chain_head_hash` to a place the database owner can't rewrite, such as a signed file in object storage or a git commit.

**Why:** The hash chain catches app-level tampering. A database owner, though, could rewrite a whole chain so that it stays consistent. Anchoring the head outside the database makes that detectable too. A compliance head will ask about it first.

**Context:** The design states this limit (eng review CF5). The head row added in D15 (`demo_sessions.chain_head_*`) already holds the value to anchor. A good place to start is a small job that signs `{session, pos, hash, time}` and stores it. Then `verify_audit_chain` can compare against the anchor.

**Pros:** It closes the one tamper case the chain can't catch.
**Cons:** About half a day. It needs a storage target and a signing key.

**Effort:** S
**Priority:** P2
**Depends on:** the database layer (Next Step 3 in the design doc).

### Move hosting to India for the pilot

**What:** Create a new Supabase project in Mumbai (ap-south-1), pin Vercel functions to `bom1`, and confirm where the AI provider processes intake text.

**Why:** In a pilot, real customer data should stay in India (DPDP, and what banks expect). This is Open Question 9 in the design doc.

**Context:** The demo uses the existing eu-west-1 project with synthetic data only, and its functions are pinned to `dub1` (D14). Migrations are in the repo. Moving means creating the project, running `supabase db push`, changing the env vars and the region in `vercel.json`, and re-running the production smoke test.

**Pros:** Removes a likely pilot blocker.
**Cons:** A second project and a migration, and the plan may cost more.

**Effort:** S
**Priority:** P2
**Depends on:** a bank agreeing to a pilot.

## Product

### Policy simulator over past cases (Approach C)

**What:** Seed 30–50 synthetic past cases. A user can then change a rule and see which decisions flip, with a per-case diff.

**Why:** This is the natural follow-on once a bank engages. It answers the SOP's question about tuning the thresholds.

**Context:** The design doc's "Approaches Considered" deferred it. The policy panel's what-if versions and the re-run diff (D7, D17) are the base: run `evaluateCase` over many cases with a candidate policy. To convince a bank it needs anonymised past cases from the bank (Open Question 8).

**Pros:** A strong second meeting.
**Cons:** About 1–2 weeks. Real value depends on the bank's data.

**Effort:** M
**Priority:** P3
**Depends on:** this demo, and a bank engaging.

## Completed
