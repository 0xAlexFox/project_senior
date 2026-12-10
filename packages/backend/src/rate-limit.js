export async function consumeAccountRequest(pool, userId) {
  const { rows } = await pool.query(
    `INSERT INTO usage_counters(user_id,bucket_start,category,used)
     VALUES($1,date_trunc('minute',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC','http-minute',1)
     ON CONFLICT (user_id,bucket_start,category)
     DO UPDATE SET used=usage_counters.used+1 WHERE usage_counters.used<120
     RETURNING used`,
    [userId],
  )
  return rows.length > 0
}
