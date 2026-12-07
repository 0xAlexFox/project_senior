export const up = (pgm) => {
  pgm.sql(`
    ALTER TABLE users ADD COLUMN recovery_codes_confirmed_at timestamptz;

    CREATE TABLE auth_attempts (
      id bigserial PRIMARY KEY,
      key_hash bytea NOT NULL,
      occurred_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX auth_attempts_key_time_idx ON auth_attempts(key_hash, occurred_at DESC);

    CREATE TABLE password_reset_sessions (
      token_hash bytea PRIMARY KEY,
      user_id uuid NOT NULL REFERENCES users(id),
      challenge_id uuid,
      created_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL,
      used_at timestamptz,
      CHECK (expires_at > created_at)
    );
    ALTER TABLE password_reset_sessions ADD CONSTRAINT password_reset_challenge_owner_fk
      FOREIGN KEY (challenge_id, user_id) REFERENCES recovery_challenges(id, user_id);
    CREATE INDEX password_reset_sessions_user_idx ON password_reset_sessions(user_id, expires_at);

    ALTER TABLE sessions ADD CONSTRAINT sessions_token_owner_unique UNIQUE(token_hash, user_id);
    CREATE TABLE telegram_link_challenges (
      id uuid PRIMARY KEY,
      user_id uuid NOT NULL REFERENCES users(id),
      session_hash bytea NOT NULL,
      nonce_hash bytea NOT NULL UNIQUE,
      telegram_user_id bigint,
      chat_id bigint,
      bot_confirmed_at timestamptz,
      browser_confirmed_at timestamptz,
      expires_at timestamptz NOT NULL,
      used_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      CHECK ((telegram_user_id IS NULL) = (chat_id IS NULL)),
      CHECK (bot_confirmed_at IS NULL OR telegram_user_id IS NOT NULL)
    );
    ALTER TABLE telegram_link_challenges ADD CONSTRAINT telegram_link_session_owner_fk
      FOREIGN KEY (session_hash, user_id) REFERENCES sessions(token_hash, user_id);
    CREATE INDEX telegram_link_challenges_user_idx ON telegram_link_challenges(user_id, expires_at);

    CREATE TABLE telegram_updates (
      update_id bigint PRIMARY KEY,
      received_at timestamptz NOT NULL DEFAULT now()
    );

  `)
}

export const down = (pgm) => {
  pgm.sql(`
    DROP TABLE telegram_updates, telegram_link_challenges, password_reset_sessions, auth_attempts;
    ALTER TABLE sessions DROP CONSTRAINT sessions_token_owner_unique;
    ALTER TABLE users DROP COLUMN recovery_codes_confirmed_at;
  `)
}
