-- Admin-approved likenesses (Dec 17 2026; owner: "support previously authorized human references through a database-backed
-- admin approval system ... revocable ... invalidated if the approved reference images are replaced").
-- A character picture (a studio_assets image) an admin approved skips the realistic-human check of the cheaper swap
-- renderer (src/studio-likeness.ts). Every approval names its documented authorization (authorization_ref). The file's identity at approval is kept (object_key, sha256, bytes): if the asset's
-- file changes, the approval no longer matches and the check runs again. Revoking sets revoked_at. Service role only.
create table if not exists public.studio_likeness_approvals (
  id uuid primary key default gen_random_uuid(),
  asset_id uuid not null references public.studio_assets(id) on delete cascade,
  user_id uuid not null,
  object_key text not null,
  sha256 text,
  bytes bigint,
  approved_by text not null,
  authorization_ref text not null,  -- the documented authorization (a signed release, its reference or where it is kept); required
  note text,                        -- optional internal note
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  revoked_by text
);
create unique index if not exists studio_likeness_approvals_live on public.studio_likeness_approvals (asset_id) where revoked_at is null;
alter table public.studio_likeness_approvals enable row level security;
revoke all on public.studio_likeness_approvals from anon, authenticated;
create policy studio_likeness_approvals_service_only on public.studio_likeness_approvals for all to service_role using (true) with check (true);
