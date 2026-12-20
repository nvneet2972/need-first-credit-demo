# Demo script: need-first credit evaluation (20 minutes)

For a meeting with the credit head of a large private-sector Indian bank. Everything on screen is synthetic: six fictional personas, simulated KYC, consents, OTPs and data sources, and the SOP's starting thresholds (policy v1), which are not any bank's policy, products or pricing. Say so once at the start and point at the "Synthetic data" badge in the top bar.

The one idea to land: **the customer's need is recorded and locked first, and every offer traces back to it**: need → consent → data → insight → rule → decision. The product the customer names is recorded, never decisive.

Rupee figures below are what the app shows under policy v1. They are checked by the browser test (`npm run e2e`) on every run.

## Before the meeting

In the hour before:

- [ ] Run the smoke test against the deployed URL, signed in as one of your invited accounts. In PowerShell: `$env:E2E_BASE_URL="https://<deployed-url>"; $env:E2E_EMAIL="<invited email>"; npm run smoke`, then type the password at the hidden prompt (so it never lands in PowerShell's history). All 5 tests must pass (a signed-out visitor only sees the sign-in page, home loads with a demo run, a decided case opens at Step 6, the audit chain verifies, the compliance dashboard loads with the chain verified). Apart from signing in it only opens pages, so it is safe against production. Afterwards delete `e2e/.results/`: a failed run's trace holds the session cookie.
- [ ] Sign in on the presenting laptop with your invited account. The top bar shows your name and **Sign out**.
- [ ] Open the deployed URL and click **Start a new demo run** on the Cases page. Wait for the button to read "Start a new demo run" again (it shows "Seeding the six personas…" while it works). Persona 1 shows "Step 1 · need intake"; personas 2–6 show "Decided".
- [ ] Check the top bar: **Acting as: Relationship manager**. Leave it there for the whole demo.
- [ ] Close every tab from an earlier run: a case page from an archived run returns "This page could not be found".
- [ ] Browser zoom so the Step 6 screen shows the rail, the middle column and the side panel without scrolling sideways (about 90% on a 1440-wide screen).
- [ ] Have the fallback ready (see "If something goes wrong"): a laptop with the repo, Docker Desktop running, `supabase start` done, `npm run dev` started, and a demo run seeded at http://localhost:3000.
- [ ] Have this script open on a second screen or printed.

## Timetable

| Minutes | Segment |
|---|---|
| 0–1 | Start a new demo run |
| 1–8 | Persona 1, live end to end: intake → lock → KYC → 3 consents + OTP → fetch → insights → Step 6 redirect → Step 7 offer and product consent |
| 8–9 | The database refusal (shown live inside persona 1, just before Lock; see the note) |
| 9–12 | Policy what-if on persona 1: `T-FOIR-B2` 50% → 35% |
| 12–17 | Personas 2–6, opened at Step 6, about a minute each |
| 17–19 | Audit viewer, compliance dashboard, referral queue |
| 19–20 | Questions |

Note on the refusal: the app shows "Try it: fetch bureau data now" only on a saved intake that is not locked yet, and the demo run has one such intake, persona 1's. So the refusal is shown during persona 1, between "Save as draft" and "Lock the need" (about minute 3), and the minute 8–9 slot becomes the place to say what it proved. The timing of the whole script is unchanged.

---

## 0–1 · Start a new demo run

| Click | Say | They see |
|---|---|---|
| **Cases** (top bar), then **Start a new demo run** | "Each meeting gets a fresh run. The last one is archived, never deleted, and its audit chain still verifies." | The button reads "Seeding the six personas…" for a few seconds. Then six rows: persona 1 "Salaried employee buying a car" at "Step 1 · need intake"; personas 2–6 "Decided", each with an outcome and a "Step 6 →" link. |

Point at the "Customer said" column: "This is what the customer said, in their words. Personas 2–6 went through exactly the steps you are about to see, through the same code and database rules."

## 1–8 · Persona 1, live end to end

### Step 1: need intake

| Click | Say | They see |
|---|---|---|
| **Salaried employee buying a car** | "A salaried customer walks in and asks for a personal loan." | The case screen: the 7-step rail on the left, "Synthetic data only" banner, Step 1 open. |
| **Use it** (next to "Script for this persona") | "The RM types the customer's words, verbatim." | The text box holds: "I need a personal loan of about 6 lakh to buy a car, want to pay it off in 5 years." |
| **Propose need lines (AI)** | "AI only helps here: it turns the words into a draft need line. It never sees the customer's data and never decides." | Within 10 seconds, an "AI proposal" note with the model and prompt version, and a need line: purpose car purchase, ₹6,00,000, 60 months, product named "personal loan". |
| Check the proposal; type **Price of what is being bought** 800000 and **Customer's own money towards it** 200000 if the AI left them empty | "The RM confirms every field. The car's on-road price comes from the dealer quote." | Hints under the fields read ₹8,00,000 and ₹2,00,000. |
| **Save as draft** | "Nothing is locked yet, so nothing can be fetched." | The verbatim quote, the need line "car purchase · ₹6,00,000 · 60 months · price ₹8,00,000 · own money ₹2,00,000 · customer named "personal loan"", a **Lock the need** button and a **Try it: fetch bureau data now** button. |

If the AI is slow or unavailable, the app opens the guided form by itself after 10 seconds, with the words kept. You can also click **Use the guided form** straight away. Fill it with: Purpose **car purchase**; Amount to borrow **600000**; Tenure **60**; Product the customer named **personal loan**; "…which is our" **Personal loan**; Price of what is being bought **800000**; Customer's own money **200000**. The redirect that follows is identical: it comes from the engine, not from the AI. The screen then says "Entered by the RM in the guided form."

### The database refusal (the 8–9 moment, shown here)

| Click | Say | They see |
|---|---|---|
| **Try it: fetch bureau data now** | "Let's try to pull the bureau report now, before the need is locked. This button skips the screen's own checks on purpose." | A red panel: **Refused by the database.** "ORDER_VIOLATION: data cannot be fetched before the need is locked (requirement is draft)". "The source was never called. The attempt is on the audit chain as order_violation_refused." The same refusal appears in the "Refused calls" panel on the right. |

Line: "The order is enforced by the database, not by the screen. Even a bug in our UI, or a developer with the API, cannot fetch data before the need is locked or without an active consent."

### Lock, KYC, consents, fetch

| Click | Say | They see |
|---|---|---|
| **Lock the need** | "Locking fixes, before any data, which products are candidates and which sources this need requires." | Step 1 turns ✓ "locked HH:MM". "Candidates fixed at lock: Personal loan, Car loan · sources: Credit bureau report, Bank statements (Account Aggregator), Employment and salary (EPFO)". |
| Step 2: **Send Aadhaar OTP (simulated)**, type any 6 digits (e.g. 123456), **Verify and record KYC** | "KYC is simulated: PAN plus Aadhaar OTP." | "PAN verified and Aadhaar OTP e-KYC passed (both simulated)." |
| Step 3, on each of the three cards: **Send consent OTP to ••••••NNNN**, 6 digits, **Verify OTP and record consent**, then **Fetch data** | "One consent per source, each with its own notice and OTP to the number registered with the source. The RM never types the customer's number. We ask for exactly the three sources this need requires, nothing else." | Each card shows What / Why ("To evaluate your locked need: car purchase") / Kept / Withdraw, then "Granted HH:MM · OTP to ••••••NNNN · valid to …" and "✓ Fetched HH:MM under consent xxxxxxxx". |
| Step 5: **Compute insights** | "A fixed set of insights, each with its source, a label and an as-of date." | The insight sheet: monthly income used **₹82,400** ("Declared ₹90,000 vs verified ₹82,400 (gap 8.4%). The lower figure is used; conflicts are never averaged."), existing EMIs **₹18,000**, credit score **761** (prime), emergency buffer **2 months** flagged. "Engine outcome recorded: Offer (in-principle)." |

### Step 6: match + decide (the redirect)

| Click | Say | They see |
|---|---|---|
| **Go to step 6: match + decide →** | "Here is the product-first redirect." | **Customer named: Personal loan → Need decides: Car loan** with the "product-first redirect" tag. "A secured car loan is usually cheaper than an unsecured personal loan (SOP §3a)." |
| Point at the five-gate table; click **Show workings** on Car loan | "Five gates for every candidate. Eligibility is the lowest of four limits." | Car loan: FOIR limit ₹11.17L (50% × ₹82,400 − ₹18,000 = max EMI ₹23,200), LTV ₹6.40L (80% of ₹8,00,000), cap ₹50.0L, requested ₹6.0L, so ₹6.0L. Rank 1, total cost ₹7,50,360. Personal loan: eligible ₹6.0L at EMI ₹13,806, rank 2, total cost ₹8,40,360. |
| Point at the decision box | "The decision, with its reason." | **Decision: Offer (in-principle) · Car loan ₹6,00,000 · 60 months · EMI ₹12,456**. "Car loan ranks first of 2 eligible products." |
| Point at "Why this offer?" on the right | "One click to the whole chain: need version, consent IDs, fetch times, insight values, rules with versions, rank. Commission is not an input." | Need v1 locked; three consents with IDs and fetch times; income ₹82,400 (verified); FOIR after this loan 37%; rules T-BUFFER-MONTHS v1, T-FOIR-B2 v1; "Commission is not an input." |

Foundation flag line: "The emergency buffer is 2 months, under 6. It is explained to the customer, never used to push a product."

### Step 7: explain, offer, record

| Click | Say | They see |
|---|---|---|
| **Explain + offer (step 7) →** | "What the customer takes home." | Customer summary: their words, what was recorded and when it was locked, the data checked with consent IDs, what it showed. **Recommended: Car loan · ₹6,00,000 · 60 months · EMI ₹12,456**, and "Also suitable: Personal loan · ₹6,00,000 · 60 months · EMI ₹13,806". |
| Point at the Car loan Key Fact Statement | "A simplified Key Fact Statement for every option, demo pricing." | Interest 9.00% a year, fixed; EMI ₹12,456 × 60; processing fee ₹3,000; amount you receive ₹5,97,000; total interest ₹1,47,360; total repaid ₹7,50,360; APR 9.22%; part-prepayment allowed. (Personal loan: fee ₹12,000, total repaid ₹8,40,360, APR 14.41%, part-prepayment not allowed.) |
| Optional: **Print / Save as PDF** | "The same page prints as the customer copy." | Print preview without the top bar, the rail, the side panel or any button: the summary and the Key Fact Statements only. Cancel the dialog. |
| Car loan: **Customer says Yes: send OTP**, 6 digits, **Verify OTP and record Yes for Car loan** | "Consent per product, and the default is No. Yes needs the customer's OTP." | "Customer's answer: Yes · confirmed by OTP …" with the Key Fact Statement's hash. The 30-day check appears as scheduled. |
| **Close the case (audit record becomes final)** | "Closing makes the audit record final: no new decision, consent or override." | "Closed. The audit record for this case is final…" |

## 9–12 · Policy what-if on persona 1

| Click | Say | They see |
|---|---|---|
| Rail: **6 Match + decide** | "Now your policy, not the SOP's. Suppose your FOIR cap for this income band were 35%, not 50%." | The Step 6 screen again, decision unchanged. |
| Policy panel: in **FOIR cap, income ₹50,000–₹1.5 lakh a month (T-FOIR-B2)** type **35** (it shows 50), then **Re-run as what-if** | "This saves a what-if policy version for this case only and re-runs the engine. No code change." | "Saved what-ifs (1)": "v1-wi-xxxxxxxx-1 · Offer (in-principle) → Offer (in-principle)"; "T-FOIR-B2: 50% → 35% (v2)"; **Car loan: Offer ₹6.0L → Offer ₹5.22L (FOIR limit now binds)**. |
| Point at the decision box | "The decision on record is untouched. The what-if is its own version, linked to the original, and both are on the audit chain." | Still **Decision: Offer (in-principle) · Car loan ₹6,00,000 · 60 months · EMI ₹12,456**, "under policy v1". |

The arithmetic, if asked: 35% × ₹82,400 − ₹18,000 = max EMI ₹10,840; over 60 months at 9% that supports about ₹5.22L, below the LTV limit of ₹6.40L, so FOIR binds.

## 12–17 · Personas 2–6 at Step 6

From **Cases**, click **Step 6 →** in each row. About one minute each: the decision, then the one-line lesson.

| Persona | They see | Say |
|---|---|---|
| 2 · Salaried couple buying a flat ("We want to buy a flat for 50 lakh, we have 12 lakh saved.") | **Decision: Offer (in-principle) · Home loan ₹20,36,000 · 240 months · EMI ₹17,993**. FOIR cap 40% × ₹45,000 = max EMI ₹18,000 → ₹20,36,000; LTV limit ₹40,00,000. Alternatives: a co-applicant's income, or an asset up to about ₹32,36,000. | "Below ₹50k a month the FOIR cap is 40%. Eligibility is the lowest of four limits, so FOIR cuts ₹38L to ₹20.36L, and we say why and what would help." |
| 3 · Self-employed doctor expanding a clinic ("I need 15 lakh against my office property to expand my clinic.") | **Decision: Refer to credit officer**. "Declared ₹1,50,000 and verified ₹95,000 income conflict; a credit officer reviews both values." | "Declared and ITR income disagree by 37%. Conflicts are never averaged: a person sees both." |
| 4 · Trader needing working capital ("I need working capital, my stock is always stuck.") | **Decision: Refer to credit officer**. "Turnover sources differ by 27.1%; a credit officer reviews all three." Business overdraft up to ₹26.25L and cash credit ₹30.0L, both referred. | "GST, ITR and bank credits are checked against each other. A gap above 20% goes to a person." |
| 5 · Manufacturer with no credit history buying a machine ("I want to buy a new machine worth 18 lakh.") | **Decision: Offer (in-principle) · Term loan (machinery) ₹13,50,000 · 60 months · EMI ₹29,185**. "No credit history: not bad history; bank-statement and GST data used instead". DSCR at ₹13,50,000: 1.40. | "No history is not bad history. DSCR 1.4 on bank and GST data; 75% of the machine's price." |
| 6 · Salaried customer with an FD and a wilful-defaulter flag ("I need 3 lakh for a few months.") | **Decision: Decline**. Personal loan and loan against FD both stop at gate 1: "The credit bureau reports a wilful-defaulter flag". | "Even a fully secured loan against an FD gets the bureau check, because every borrowing need runs the hard stops. The decline is in plain language." |

## 17–19 · Audit viewer and compliance dashboard

| Click | Say | They see |
|---|---|---|
| Cases → persona 1 → **Audit record** (in the breadcrumb) | "Every step you saw is an event on a hash chain, written by the database in the same transaction." | **Chain verified ✓ (N events)**. The event timeline includes "Out-of-order step refused" (the Try-it fetch), "Need locked", each "Consent granted" and "Data fetched", "Decision recorded" under v1, "What-if policy created" and its re-run, "Customer said yes" and "Case closed". "Policy versions used" lists v1 and the what-if. |
| **Compliance metrics** (top bar) | "The SOP's monthly report, computed live from this run." | **Audit chain: Verified ✓**. **Bureau pulls without a borrowing need: 0 ✓** (target 0). Referral rate 33% (2 of 6 decided need lines). Override rate 0%. Consents by need type, purpose and source. |
| Optional: **Referral queue** (top bar) | "What waits for a credit officer." | Under "Referred, no override requested": the doctor (persona 3) and the trader (persona 4). |

## 19–20 · Questions

Likely questions and short answers:

- "Can we use our own thresholds?" Yes: they are versioned configuration. The what-if you saw is the same mechanism; a pilot loads your policy numbers as a new version.
- "Where does the data come from in a pilot?" Your existing vendors (Account Aggregator, bureau, GST and ITR routes). The demo simulates them; the consent and order rules stay the same.
- "Where is it hosted?" This demo runs in an EU region with synthetic data only. A pilot runs in India.
- "Does AI make credit decisions?" No. AI only drafts the need line from the customer's words; the RM confirms it, and a deterministic engine decides.

---

## If something goes wrong

| Risk | Fallback |
|---|---|
| AI intake slow or failing | Do nothing: after 10 seconds the guided form opens with the words kept. Or click **Use the guided form** at once. Field values are under Step 1 above. Say: "The redirect comes from the engine, so the result is the same." |
| Network down, or the deployed app or database unreachable (the Cases page says "The database is not reachable") | Switch to the local run on the laptop: Docker Desktop running, `supabase start`, `npm run dev`, open http://localhost:3000, click **Start a new demo run**. Use the guided form (no AI without a network). |
| "Start a new demo run" shows an error | Click it once more. If it fails again, switch to the local run. |
| A page says "This page could not be found" | The tab is from an archived run. Click **Cases** in the top bar and open the case again. |
| The sign-in page appears mid-demo | The session ended (signed out elsewhere, or the account was removed from the invite list). Sign in again; the page you were on reopens. |
| A button says "can't" or "switch role" | The role switcher moved. Set **Acting as** back to **Relationship manager**. |
| What-if shows an error | The value must be a percent within the allowed range (type 35, not 0.35). Click **Reset to v1** and try again. |
| Persona 1 got into a bad state mid-demo | Start a new demo run (about 5 seconds) and redo persona 1 with the guided form. |
| Running late | Skip the print preview and the referral queue; open only personas 2, 3 and 6 at Step 6. |

## Open items before deploying

These are still to be done by the user or integrator. None of them is done by the test suite.

1. **Switch off sign-ups** in the cloud Supabase project (Authentication → Sign In / Providers → "Allow new users to sign up" off). The app also refuses any account that is not on its own invite list, so this is the second lock, not the only one.
2. **Confirm plan tiers** for Supabase and Vercel (a paused free-tier database fails the smoke test; check function time limits for "Start a new demo run").
3. **`supabase db push`** to apply the migrations to the cloud project, then seed nothing by hand: the first "Start the demo run" click seeds.
4. **Vercel production deploy** with functions pinned to `dub1`, next to the eu-west-1 database: add `vercel.json` with `"regions": ["dub1"]` (not in the repo yet). Preview deployments off (one database).
5. **Set environment variables** in Vercel production: `SUPABASE_DB_URL` (the cloud project's connection string), `SUPABASE_URL` and `SUPABASE_ANON_KEY` (the cloud project's API URL and anon key, for sign-in; server-side only, never `NEXT_PUBLIC_`), and `ANTHROPIC_API_KEY` (AI intake; without it, Step 1 opens the guided form). The service-role key does **not** go to Vercel.
6. **Invite the demo accounts** from your own terminal, pointed at the cloud project. In PowerShell, set `$env:SUPABASE_URL="https://<project-ref>.supabase.co"` (not a secret), then run `npm run invite '--' add <email> --label "<name>" --allow-remote` once per person. It asks, at hidden prompts, for the cloud database connection string, the service-role key and the new account's password (12 characters or more), so none of them lands in PowerShell's history. `npm run invite '--' list --allow-remote` shows who is invited; `npm run invite '--' remove <email> --allow-remote` takes someone off, and their next click is refused. (The `--` is quoted because PowerShell's npm launcher otherwise drops it and npm then rejects `--label`.)
7. **Rate-limit sign-in** with a Vercel Firewall rule on `POST /login` keyed on the client IP (for example 10 a minute). Supabase sees every sign-in coming from Vercel's servers, so its own per-IP limit is shared by all visitors: without this, a stranger's wrong guesses could lock out the presenter just before the meeting. Also check the hosted project's Auth settings match `supabase/config.jsonc` (sign-ups off, anonymous sign-ins off, no external providers): that file only configures the local stack.
8. Run the smoke test against production (see "Before the meeting"), then do one full dry run of this script on the deployed URL, timed.

## Running the tests

- `npm run e2e`: the whole script above, minutes 0–19, against http://localhost:3000 (the dev server must already be running). It starts new demo runs on the local database (older runs are archived), drives persona 1 with the guided form (it never calls the AI), checks the print layout, and finishes by starting one more fresh run, so persona 1 is waiting at intake. It refuses to run against a non-local URL.
- `npm run smoke`: the read-only pre-meeting check; set `E2E_BASE_URL` and `E2E_EMAIL` for the deployed URL and type the password when asked.
- Sign-in for the tests: locally, the tests create a throwaway account (`e2e@demo.test`) with a fresh random password each run, which is never printed, and take it off the invite list again at the end. `npm run e2e` also checks the sign-in refusals: signed-out visitors are sent to sign in, a wrong password is refused, and a real server action replayed without a session is refused by the action itself, not just by the redirect.
- Local accounts for yourself: `npm run invite '--' add <email>` with no `--allow-remote` adds them to the local Supabase only.
- Failure traces and the HTML report go to `e2e/.results/` (git-ignored): `npx playwright show-report e2e/.results/report`.
