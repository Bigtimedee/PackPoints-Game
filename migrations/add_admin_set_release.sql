BEGIN;
-- Two-click admin set release. Additive. Does not enroll Daily 5 or clear 1991 Upper Deck.

CREATE TABLE IF NOT EXISTS admin_set_release_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL,
  set_id varchar NOT NULL REFERENCES game_sets(id) ON DELETE CASCADE,
  source_kind text NOT NULL,
  status text NOT NULL,
  total_count integer NOT NULL DEFAULT 0,
  processed_count integer NOT NULL DEFAULT 0,
  pass_count integer NOT NULL DEFAULT 0,
  held_count integer NOT NULL DEFAULT 0,
  disk_use_ratio real,
  active_manifest_version integer NOT NULL DEFAULT 0,
  error text,
  created_by varchar NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  CONSTRAINT admin_set_release_jobs_status CHECK (status IN ('queued','running','complete','refused')),
  CONSTRAINT admin_set_release_jobs_source CHECK (source_kind IN ('catalog','registry'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_admin_set_release_request ON admin_set_release_jobs (request_id);
CREATE INDEX IF NOT EXISTS idx_admin_set_release_jobs_set ON admin_set_release_jobs (set_id, created_at);

CREATE TABLE IF NOT EXISTS admin_set_release_cards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES admin_set_release_jobs(id) ON DELETE CASCADE,
  set_id varchar NOT NULL,
  card_key text NOT NULL,
  card_id varchar,
  player text NOT NULL,
  number text,
  status text NOT NULL,
  reason text,
  source_sha text,
  name_box jsonb,
  mask_filename text,
  inserted_by_job boolean NOT NULL DEFAULT false,
  prior_flags jsonb,
  attempt integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT admin_set_release_cards_status CHECK (status IN ('pending','fetching','pass','held'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_admin_set_release_card_key ON admin_set_release_cards (job_id, card_key);
CREATE INDEX IF NOT EXISTS idx_admin_set_release_cards_card ON admin_set_release_cards (card_id);
ALTER TABLE admin_set_release_cards ADD COLUMN IF NOT EXISTS prior_flags jsonb;

CREATE TABLE IF NOT EXISTS admin_set_release_manifests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  set_id varchar NOT NULL REFERENCES game_sets(id) ON DELETE CASCADE,
  version integer NOT NULL,
  job_id uuid REFERENCES admin_set_release_jobs(id),
  member_count integer NOT NULL,
  membership_sha varchar(64) NOT NULL,
  cover_card_ids jsonb NOT NULL,
  verification jsonb,
  created_by varchar NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_admin_set_release_manifest_version ON admin_set_release_manifests (set_id, version);
CREATE UNIQUE INDEX IF NOT EXISTS uq_admin_set_release_manifest_active ON admin_set_release_manifests (set_id) WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS admin_set_release_members (
  manifest_id uuid NOT NULL REFERENCES admin_set_release_manifests(id) ON DELETE CASCADE,
  card_id varchar NOT NULL,
  set_id varchar NOT NULL,
  PRIMARY KEY (manifest_id, card_id)
);
CREATE INDEX IF NOT EXISTS idx_admin_set_release_members_set ON admin_set_release_members (set_id);

COMMIT;
