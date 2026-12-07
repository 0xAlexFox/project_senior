export const up = (pgm) => {
  pgm.sql(`
    ALTER TABLE users ADD COLUMN recovery_codes_generation uuid;
    CREATE TABLE account_deletions (
      user_id uuid PRIMARY KEY REFERENCES users(id),
      queued_at timestamptz NOT NULL DEFAULT now(),
      processed_at timestamptz
    );
  `)
}

export const down = (pgm) => {
  pgm.sql(
    'DROP TABLE account_deletions; ALTER TABLE users DROP COLUMN recovery_codes_generation;',
  )
}
