export const up = (pgm) => {
  pgm.sql(`
    CREATE TABLE users (
      id uuid PRIMARY KEY,
      login text NOT NULL,
      display_name text NOT NULL,
      time_zone text NOT NULL DEFAULT 'Europe/Moscow',
      password_hash text NOT NULL,
      version integer NOT NULL DEFAULT 1 CHECK (version > 0),
      created_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz,
      CONSTRAINT users_login_normalized CHECK (login = lower(btrim(login)) AND login <> '')
    );
    CREATE UNIQUE INDEX users_login_active_idx ON users (login) WHERE deleted_at IS NULL;
    CREATE TABLE settings (
      user_id uuid PRIMARY KEY REFERENCES users(id),
      save_new_results boolean NOT NULL DEFAULT false,
      version integer NOT NULL DEFAULT 1 CHECK (version > 0)
    );
    CREATE TABLE sessions (
      token_hash bytea PRIMARY KEY,
      user_id uuid NOT NULL REFERENCES users(id),
      created_at timestamptz NOT NULL DEFAULT now(),
      last_seen_at timestamptz NOT NULL DEFAULT now(),
      absolute_expiry timestamptz NOT NULL,
      reauth_until timestamptz,
      revoked_at timestamptz,
      CHECK (absolute_expiry > created_at)
    );
    CREATE INDEX sessions_user_idx ON sessions(user_id, absolute_expiry);
    CREATE TABLE api_keys (
      id uuid PRIMARY KEY,
      user_id uuid NOT NULL REFERENCES users(id),
      public_key_id text NOT NULL UNIQUE,
      secret_hash bytea NOT NULL,
      mask text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      last_used_at timestamptz,
      revoked_at timestamptz
    );
    CREATE UNIQUE INDEX api_keys_one_active_idx ON api_keys(user_id) WHERE revoked_at IS NULL;
    CREATE TABLE telegram_links (
      user_id uuid PRIMARY KEY REFERENCES users(id),
      telegram_user_id bigint NOT NULL UNIQUE,
      chat_id bigint NOT NULL,
      confirmed_at timestamptz NOT NULL
    );
    CREATE TABLE recovery_challenges (
      id uuid PRIMARY KEY,
      user_id uuid NOT NULL REFERENCES users(id),
      nonce_hash bytea NOT NULL,
      expires_at timestamptz NOT NULL,
      attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
      used_at timestamptz
    );
    CREATE INDEX recovery_challenges_user_idx ON recovery_challenges(user_id, expires_at);
    CREATE TABLE recovery_codes (
      id uuid PRIMARY KEY,
      user_id uuid NOT NULL REFERENCES users(id),
      challenge_id uuid REFERENCES recovery_challenges(id),
      code_hash bytea NOT NULL,
      used_at timestamptz
    );
    CREATE INDEX recovery_codes_user_unused_idx ON recovery_codes(user_id) WHERE used_at IS NULL;
    CREATE TABLE conversion_jobs (
      id uuid PRIMARY KEY,
      user_id uuid NOT NULL REFERENCES users(id),
      source text NOT NULL CHECK (source IN ('web', 'api')),
      conversion text NOT NULL CHECK (conversion IN ('jpeg-to-png', 'png-to-jpeg', 'docx-to-pdf')),
      status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','succeeded','failed','cancelled')),
      stage text NOT NULL DEFAULT 'queued' CHECK (stage IN ('queued','validating','converting','retrying','completed','failed','cancelled')),
      version integer NOT NULL DEFAULT 1 CHECK (version > 0),
      lease_id uuid,
      lease_until timestamptz,
      attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
      save_snapshot boolean NOT NULL DEFAULT false,
      input_key text NOT NULL,
      input_hash bytea NOT NULL,
      result_id uuid,
      error_code text,
      created_at timestamptz NOT NULL DEFAULT now(),
      started_at timestamptz,
      finished_at timestamptz,
      CHECK ((lease_id IS NULL) = (lease_until IS NULL)),
      CHECK ((status IN ('succeeded','failed','cancelled')) = (finished_at IS NOT NULL))
    );
    ALTER TABLE conversion_jobs ADD CONSTRAINT conversion_jobs_id_owner_unique UNIQUE(id, user_id);
    CREATE INDEX conversion_jobs_owner_idx ON conversion_jobs(user_id, created_at DESC);
    CREATE INDEX conversion_jobs_lease_idx ON conversion_jobs(lease_until) WHERE status = 'running';
    CREATE TABLE stored_files (
      id uuid PRIMARY KEY,
      user_id uuid NOT NULL REFERENCES users(id),
      job_id uuid NOT NULL UNIQUE,
      storage_key text NOT NULL UNIQUE,
      safe_name text NOT NULL,
      mime_type text NOT NULL,
      bytes bigint NOT NULL CHECK (bytes >= 0),
      checksum bytea NOT NULL,
      expires_at timestamptz,
      deleted_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    ALTER TABLE stored_files ADD CONSTRAINT stored_files_job_owner_fk FOREIGN KEY(job_id, user_id) REFERENCES conversion_jobs(id, user_id);
    CREATE INDEX stored_files_owner_idx ON stored_files(user_id, created_at DESC) WHERE deleted_at IS NULL;
    CREATE INDEX stored_files_expiry_idx ON stored_files(expires_at) WHERE deleted_at IS NULL;
    ALTER TABLE conversion_jobs ADD CONSTRAINT conversion_jobs_result_fk FOREIGN KEY(result_id) REFERENCES stored_files(id) DEFERRABLE INITIALLY DEFERRED;
    CREATE TABLE quota_reservations (
      job_id uuid PRIMARY KEY REFERENCES conversion_jobs(id),
      bytes bigint NOT NULL CHECK (bytes >= 0),
      slots integer NOT NULL CHECK (slots > 0),
      expires_at timestamptz NOT NULL
    );
    CREATE INDEX quota_reservations_expiry_idx ON quota_reservations(expires_at);
    CREATE TABLE idempotency_records (
      user_id uuid NOT NULL REFERENCES users(id),
      route text NOT NULL,
      key text NOT NULL,
      request_fingerprint bytea NOT NULL,
      job_id uuid NOT NULL,
      expires_at timestamptz NOT NULL,
      PRIMARY KEY(user_id, route, key)
    );
    ALTER TABLE idempotency_records ADD CONSTRAINT idempotency_job_owner_fk FOREIGN KEY(job_id, user_id) REFERENCES conversion_jobs(id, user_id);
    CREATE INDEX idempotency_expiry_idx ON idempotency_records(expires_at);
    CREATE TABLE usage_counters (
      user_id uuid NOT NULL REFERENCES users(id),
      bucket_start timestamptz NOT NULL,
      category text NOT NULL,
      used bigint NOT NULL DEFAULT 0 CHECK (used >= 0),
      PRIMARY KEY(user_id, bucket_start, category)
    );
  `)
}

export const down = (pgm) => {
  pgm.sql(
    'DROP TABLE usage_counters, idempotency_records, quota_reservations, stored_files, conversion_jobs, recovery_codes, recovery_challenges, telegram_links, api_keys, sessions, settings, users',
  )
}
