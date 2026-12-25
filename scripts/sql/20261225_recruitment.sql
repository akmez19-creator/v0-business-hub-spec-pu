-- Standalone, server-only recruitment records. No triggers or writes on existing tables.
begin;
create schema if not exists recruitment;
revoke all on schema recruitment from public, anon, authenticated;
create table if not exists recruitment.control (
  singleton boolean primary key default true check(singleton),
  revision integer not null default 0,
  settings jsonb not null,
  installed_at timestamptz not null default clock_timestamp(),
  last_scan timestamptz not null default clock_timestamp(),
  mode_since timestamptz not null default clock_timestamp()
);
insert into recruitment.control(settings) values
('{"mode":"paused","intake":"open","rate":75,"collect":true,"faq":true,"invite":false,"location":"","adIds":[]}')
on conflict do nothing;
create table if not exists recruitment.slots (
  id uuid primary key default gen_random_uuid(),
  starts timestamptz not null unique,
  capacity integer not null check(capacity between 1 and 50),
  paused boolean not null default false
);
create table if not exists recruitment.applicants (
  id uuid primary key default gen_random_uuid(),
  business text not null check(business in ('MBM','DBM')),
  channel text not null check(channel in ('messenger','whatsapp','manual')),
  contact text,
  name text not null,
  details text not null default '',
  stage text not null default 'new' check(stage in ('new','waitlist','shortlisted','scheduled','attended','missed','hired','declined','withdrawn')),
  slot_id uuid references recruitment.slots,
  owner_id uuid,
  owner_name text,
  updated_at timestamptz not null default now(),
  check ((channel='manual')=(contact is null)),
  unique(business,channel,contact)
);
create table if not exists recruitment.turns (
  channel text not null,
  inbound_id text not null,
  applicant_id uuid not null references recruitment.applicants,
  received timestamptz not null,
  body text not null,
  restricted boolean not null default false,
  reason text,
  resolved boolean not null default false,
  reply text,
  claimed timestamptz,
  sent_at timestamptz,
  outbound_id text,
  status text check(status in ('sending','sent','unknown','failed')),
  primary key(channel,inbound_id),
  unique(channel,outbound_id)
);
create index if not exists recruitment_latest on recruitment.turns(applicant_id,received desc,inbound_id desc);
create table if not exists recruitment.activity (
  revision integer primary key,
  at timestamptz not null default clock_timestamp(),
  actor_id uuid,
  actor text not null,
  action text not null,
  subject_id uuid
);
revoke all on all tables in schema recruitment from public, anon, authenticated;
alter table recruitment.control enable row level security;
alter table recruitment.applicants enable row level security;
alter table recruitment.slots enable row level security;
alter table recruitment.turns enable row level security;
alter table recruitment.activity enable row level security;
commit;
