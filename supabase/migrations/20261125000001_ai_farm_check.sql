-- Farm check (AI): signals the records can hold, and the farmer's consent, usage and feedback.
--
-- No question, AI answer or farm record is stored here: the phone sends a digest with each request, the
-- API passes it to the AI service and returns the reply. Only counts and the farmer's own verdicts and
-- tapped answers are kept.

-- Body temperature when the problem was seen, and the group an animal lives with (a pen, kraal or
-- grazing group), so similar cases can be told apart from cases that may be spreading.
alter table public.animal_health_records
  add column temperature_c numeric(3,1) check (temperature_c between 30 and 45);
alter table public.cattle
  add column herd_group text check (char_length(herd_group) between 1 and 60);

-- Consent: records leave for an outside AI service only while consent_at is set, and only to the service
-- and terms the farmer agreed to (consent_for): changing either asks again.
create table public.ai_settings (
  owner_id    uuid primary key references public.farmer_accounts(id) on delete cascade,
  consent_at  timestamptz,
  consent_for text check (char_length(consent_for) <= 60),
  updated_at  timestamptz not null default now()
);

-- One row per request to the AI, for the monthly limits and to measure cost.
create table public.ai_requests (
  id             uuid primary key default gen_random_uuid(),
  owner_id       uuid not null references public.farmer_accounts(id) on delete cascade,
  kind           text not null check (kind in ('farm_check', 'ask', 'explain', 'vet_note')),
  status         text not null default 'running' check (status in ('running', 'done', 'failed')),
  model          text,
  input_tokens   integer,
  output_tokens  integer,
  created_at     timestamptz not null default now()
);
create index ai_requests_owner_time_idx on public.ai_requests (owner_id, created_at);
create index ai_requests_time_idx on public.ai_requests (created_at);

-- What the farmer said about a concern: the measure of whether Farm check is right.
create table public.ai_feedback (
  owner_id     uuid not null references public.farmer_accounts(id) on delete cascade,
  concern_key  text not null check (char_length(concern_key) between 1 and 200),
  source       text not null check (source in ('signal', 'ai')),
  confidence   text check (confidence in ('low', 'medium', 'high')),
  verdict      text check (verdict in ('useful', 'not_a_problem', 'vet_confirmed')),
  question     text check (char_length(question) <= 300),
  answer       text check (char_length(answer) <= 200),
  answered_on  date,
  updated_at   timestamptz not null default now(),
  primary key (owner_id, concern_key)
);

-- Same lockout as every other table: only the API reads and writes them.
alter table public.ai_settings enable row level security;
alter table public.ai_requests enable row level security;
alter table public.ai_feedback enable row level security;
revoke all on public.ai_settings, public.ai_requests, public.ai_feedback from anon, authenticated;
