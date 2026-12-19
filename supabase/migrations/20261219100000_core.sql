-- Core schema for the need-first credit demo.
-- Money is integer rupees (bigint). Every case row hangs off a demo session.
-- Writes go only through the SECURITY DEFINER functions in *_functions.sql
-- (eng review D16); the app's service role can read but not write tables.

-- ---------------------------------------------------------------------------
-- Catalog lists. engine/sources.ts and engine/products.ts own these lists; a
-- test keeps the two in sync (D8, D21). CHECKs apply to catalog references
-- only; the customer's own words for a product stay free text.
-- ---------------------------------------------------------------------------
create function public.catalog_sources() returns text[]
language sql immutable as $$
  select array['bureau','commercial_bureau','aa_statements','epfo_salary','itr','gst','land_records','udyam','bank_internal']::text[]
$$;

-- Sources that need a customer consent: every source except the bank's own records (D18).
create function public.catalog_consented_sources() returns text[]
language sql immutable as $$
  select array['bureau','commercial_bureau','aa_statements','epfo_salary','itr','gst','land_records','udyam']::text[]
$$;

create function public.catalog_products() returns text[]
language sql immutable as $$
  select array['home_loan','lap','personal_loan','car_loan','lafd','business_od','cash_credit','term_loan_machinery']::text[]
$$;

create function public.catalog_purposes() returns text[]
language sql immutable as $$
  select array['home_purchase','car_purchase','machinery_purchase','working_capital','business_expansion','personal_expense','short_term_personal']::text[]
$$;

create function public.catalog_customer_types() returns text[]
language sql immutable as $$
  select array['salaried','self_employed','proprietor']::text[]
$$;

create function public.catalog_collateral_types() returns text[]
language sql immutable as $$
  select array['property','vehicle','fd','stock_debtors','machinery']::text[]
$$;

-- ---------------------------------------------------------------------------
-- Demo sessions: a clean run each time; old sessions are archived, never
-- deleted. Each session carries the head of its own audit hash chain.
-- ---------------------------------------------------------------------------
create table public.demo_sessions (
  id uuid primary key default gen_random_uuid(),
  label text not null,
  started_at timestamptz not null default now(),
  -- Demo clock for the 30-day check (D5): days added to "now" when reading.
  clock_offset_days integer not null default 0 check (clock_offset_days between 0 and 400),
  archived_at timestamptz,
  created_by text not null,
  chain_head_pos bigint not null default 0,
  chain_head_hash text not null default 'GENESIS',
  created_at timestamptz not null default now()
);

create table public.cases (
  id uuid primary key default gen_random_uuid(),
  demo_session_id uuid not null references public.demo_sessions (id),
  persona_template text,
  customer_type text not null check (customer_type = any (public.catalog_customer_types())),
  date_of_birth date not null,
  declared_monthly_income bigint check (declared_monthly_income >= 0),
  declared_annual_turnover bigint check (declared_annual_turnover >= 0),
  status text not null default 'open' check (status in ('open', 'decided', 'closed')),
  created_at timestamptz not null default now()
);

-- One row per requirement version (SOP §3). Editing a locked requirement
-- creates a new draft version; the old one becomes superseded.
create table public.requirements (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references public.cases (id),
  requirement_id uuid not null,
  version integer not null check (version >= 1),
  status text not null default 'draft' check (status in ('draft', 'locked', 'superseded')),
  locked_at timestamptz,
  supersedes_version integer,
  change_reason text,
  channel text not null default 'branch',
  captured_by text not null,
  ai_model text,
  ai_prompt_version text,
  -- Only the hash of the customer's words is kept here; the text itself sits
  -- in requirement_texts, which can be erased (D20).
  verbatim_sha256 text not null,
  created_at timestamptz not null default now(),
  unique (requirement_id, version),
  check ((version = 1) = (supersedes_version is null)),
  check (version = 1 or nullif(btrim(change_reason), '') is not null),
  check ((status = 'draft') = (locked_at is null))
);

-- At most one open (draft or locked) version per requirement.
create unique index requirements_one_open_version on public.requirements (requirement_id)
  where status in ('draft', 'locked');

-- The customer's verbatim words. Deletable on request; nothing else is.
create table public.requirement_texts (
  requirement_row_id uuid primary key references public.requirements (id),
  verbatim text not null check (char_length(verbatim) between 1 and 1000),
  created_at timestamptz not null default now()
);

create table public.need_lines (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references public.cases (id),
  requirement_row_id uuid not null references public.requirements (id),
  line_no integer not null check (line_no >= 1),
  need_type text not null default 'borrow' check (need_type = 'borrow'),
  purpose text not null check (purpose = any (public.catalog_purposes())),
  named_product text,
  named_product_id text check (named_product_id is null or named_product_id = any (public.catalog_products())),
  amount bigint not null check (amount > 0),
  tenure_months integer check (tenure_months > 0),
  asset_price bigint check (asset_price >= 0),
  own_contribution bigint check (own_contribution >= 0),
  collateral jsonb check (collateral is null or (collateral ->> 'type') = any (public.catalog_collateral_types())),
  -- Fixed at lock (SOP §3): which products are considered and which sources may be fetched.
  candidate_products text[] not null default '{}' check (candidate_products <@ public.catalog_products()),
  required_sources text[] not null default '{}' check (required_sources <@ public.catalog_sources()),
  created_at timestamptz not null default now(),
  unique (requirement_row_id, line_no)
);

create table public.kyc_checks (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references public.cases (id),
  method text not null,
  passed boolean not null,
  details jsonb not null default '{}',
  checked_at timestamptz not null default now()
);

-- One consent per source (SOP §5), each with its plain-language notice.
create table public.consents (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references public.cases (id),
  requirement_row_id uuid not null references public.requirements (id),
  need_line_id uuid not null references public.need_lines (id),
  source text not null check (source = any (public.catalog_consented_sources())),
  notice jsonb not null check (notice ?& array['what', 'why', 'retention', 'withdraw']),
  status text not null default 'active' check (status in ('active', 'withdrawn', 'expired')),
  otp_verified_at timestamptz not null,
  granted_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null,
  withdrawn_at timestamptz,
  check (expires_at > granted_at),
  check ((status = 'withdrawn') = (withdrawn_at is not null))
);

-- Binds an unchanged consent to the matching need line of a later
-- requirement version (carry-forward). The consent row itself never changes.
create table public.consent_links (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references public.cases (id),
  consent_id uuid not null references public.consents (id),
  requirement_row_id uuid not null references public.requirements (id),
  need_line_id uuid not null references public.need_lines (id),
  from_requirement_row_id uuid not null references public.requirements (id),
  from_need_line_id uuid not null references public.need_lines (id),
  created_at timestamptz not null default now(),
  unique (consent_id, need_line_id)
);

create table public.fetches (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references public.cases (id),
  requirement_row_id uuid not null references public.requirements (id),
  need_line_id uuid not null references public.need_lines (id),
  -- Null only for the bank's own records, which need no consent (D18).
  consent_id uuid references public.consents (id),
  source text not null check (source = any (public.catalog_sources())),
  payload jsonb not null,
  fetched_at timestamptz not null default clock_timestamp(),
  check ((source = 'bank_internal') = (consent_id is null))
);

-- Policy versions. v1 is the baseline for the whole demo; what-ifs are
-- bound to one case and differ from their baseline in thresholds only (D26).
create table public.policies (
  id uuid primary key default gen_random_uuid(),
  version text not null unique,
  kind text not null check (kind in ('baseline', 'what_if')),
  based_on_version text references public.policies (version),
  case_id uuid references public.cases (id),
  label text not null,
  document jsonb not null,
  content_hash text not null,
  created_by text not null,
  created_at timestamptz not null default now(),
  check ((kind = 'baseline') = (case_id is null)),
  check ((kind = 'baseline') = (based_on_version is null))
);

create table public.insight_sheets (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references public.cases (id),
  requirement_row_id uuid not null references public.requirements (id),
  need_line_id uuid not null references public.need_lines (id),
  policy_version text not null references public.policies (version),
  fetch_ids uuid[] not null,
  sheet jsonb not null,
  engine_version text not null,
  as_of timestamptz not null,
  created_at timestamptz not null default now()
);

-- One row per evaluation of a need line. The "Why this offer?" chain and the
-- re-run diff are rendered from these stored references, never recomputed.
create table public.decisions (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references public.cases (id),
  requirement_row_id uuid not null references public.requirements (id),
  need_line_id uuid not null references public.need_lines (id),
  insight_sheet_id uuid not null references public.insight_sheets (id),
  policy_version text not null references public.policies (version),
  policy_kind text not null check (policy_kind in ('baseline', 'what_if')),
  engine_version text not null,
  as_of timestamptz not null,
  consent_ids uuid[] not null,
  fetch_ids uuid[] not null,
  products jsonb not null,
  decision jsonb not null,
  outcome text not null check (outcome in ('offer', 'refer', 'need_more_data', 'decline')),
  offered_product text check (offered_product is null or offered_product = any (public.catalog_products())),
  offered_amount bigint check (offered_amount > 0),
  rerun_of_decision_id uuid references public.decisions (id),
  created_at timestamptz not null default now(),
  check ((outcome = 'offer') = (offered_product is not null and offered_amount is not null))
);

-- Metrics and Step 7 read baseline decisions only (D26).
create view public.baseline_decisions with (security_invoker = true) as
  select * from public.decisions where policy_kind = 'baseline';

-- Indexes on filtered foreign keys (CF6).
create index cases_demo_session_id_idx on public.cases (demo_session_id);
create index requirements_case_id_idx on public.requirements (case_id);
create index need_lines_requirement_row_id_idx on public.need_lines (requirement_row_id);
create index kyc_checks_case_id_idx on public.kyc_checks (case_id);
create index consents_need_line_id_idx on public.consents (need_line_id);
create index consent_links_need_line_id_idx on public.consent_links (need_line_id);
create index fetches_need_line_id_idx on public.fetches (need_line_id);
create index policies_case_id_idx on public.policies (case_id);
create index insight_sheets_need_line_id_idx on public.insight_sheets (need_line_id);
create index decisions_need_line_id_idx on public.decisions (need_line_id);
create index decisions_case_id_idx on public.decisions (case_id);

-- Row Level Security on every table, with no policies: the anon and
-- authenticated roles read and write nothing.
alter table public.demo_sessions enable row level security;
alter table public.cases enable row level security;
alter table public.requirements enable row level security;
alter table public.requirement_texts enable row level security;
alter table public.need_lines enable row level security;
alter table public.kyc_checks enable row level security;
alter table public.consents enable row level security;
alter table public.consent_links enable row level security;
alter table public.fetches enable row level security;
alter table public.policies enable row level security;
alter table public.insight_sheets enable row level security;
alter table public.decisions enable row level security;
