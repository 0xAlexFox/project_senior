export const up = (pgm) => {
  pgm.sql(`
    ALTER TABLE recovery_challenges ADD CONSTRAINT recovery_challenges_id_owner_unique UNIQUE (id, user_id);
    ALTER TABLE recovery_codes DROP CONSTRAINT recovery_codes_challenge_id_fkey;
    ALTER TABLE recovery_codes ADD CONSTRAINT recovery_codes_challenge_owner_fk
      FOREIGN KEY (challenge_id, user_id) REFERENCES recovery_challenges (id, user_id);

    ALTER TABLE stored_files ADD CONSTRAINT stored_files_result_owner_unique UNIQUE (id, job_id, user_id);
    ALTER TABLE conversion_jobs DROP CONSTRAINT conversion_jobs_result_fk;
    ALTER TABLE conversion_jobs ADD CONSTRAINT conversion_jobs_result_owner_fk
      FOREIGN KEY (result_id, id, user_id) REFERENCES stored_files (id, job_id, user_id)
      DEFERRABLE INITIALLY DEFERRED;
  `)
}

export const down = (pgm) => {
  pgm.sql(`
    ALTER TABLE conversion_jobs DROP CONSTRAINT conversion_jobs_result_owner_fk;
    ALTER TABLE conversion_jobs ADD CONSTRAINT conversion_jobs_result_fk
      FOREIGN KEY (result_id) REFERENCES stored_files (id) DEFERRABLE INITIALLY DEFERRED;
    ALTER TABLE stored_files DROP CONSTRAINT stored_files_result_owner_unique;

    ALTER TABLE recovery_codes DROP CONSTRAINT recovery_codes_challenge_owner_fk;
    ALTER TABLE recovery_codes ADD CONSTRAINT recovery_codes_challenge_id_fkey
      FOREIGN KEY (challenge_id) REFERENCES recovery_challenges (id);
    ALTER TABLE recovery_challenges DROP CONSTRAINT recovery_challenges_id_owner_unique;
  `)
}
