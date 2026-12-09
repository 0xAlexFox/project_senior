export const up = (pgm) => {
  pgm.sql(`
    CREATE TABLE upload_claims (
      user_id uuid NOT NULL REFERENCES users(id),
      key text NOT NULL,
      token uuid NOT NULL,
      expires_at timestamptz NOT NULL,
      PRIMARY KEY (user_id,key)
    );
    CREATE INDEX upload_claims_expiry_idx ON upload_claims(expires_at);
    ALTER TABLE conversion_jobs ADD COLUMN input_deleted_at timestamptz;
    ALTER TABLE stored_files ADD COLUMN physically_deleted_at timestamptz;
    CREATE INDEX stored_files_cleanup_idx ON stored_files(deleted_at)
      WHERE deleted_at IS NOT NULL AND physically_deleted_at IS NULL;
    CREATE INDEX conversion_jobs_input_cleanup_idx ON conversion_jobs(finished_at)
      WHERE finished_at IS NOT NULL AND input_deleted_at IS NULL;
  `)
}

export const down = (pgm) => {
  pgm.sql(`
    DROP TABLE upload_claims;
    DROP INDEX stored_files_cleanup_idx, conversion_jobs_input_cleanup_idx;
    ALTER TABLE conversion_jobs DROP COLUMN input_deleted_at;
    ALTER TABLE stored_files DROP COLUMN physically_deleted_at;
  `)
}
