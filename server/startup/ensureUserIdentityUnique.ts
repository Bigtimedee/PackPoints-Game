/**
 * user_identities(provider, provider_user_id) must be unique before Google or
 * Apple can trust a subject. Boot keeps the oldest row of any duplicate pair,
 * then creates the index. Existing workos rows are not dropped.
 */
export const DEDUPE_USER_IDENTITY_SQL = `
DELETE FROM user_identities
WHERE id IN (
  SELECT id FROM (
    SELECT id, row_number() OVER (
      PARTITION BY provider, provider_user_id
      ORDER BY created_at ASC NULLS LAST, id ASC
    ) AS n
    FROM user_identities
  ) ranked
  WHERE n > 1
)`;

export const ENSURE_USER_IDENTITY_UNIQUE_SQL =
  "CREATE UNIQUE INDEX IF NOT EXISTS uq_user_identities_provider_user ON user_identities (provider, provider_user_id)";

export async function ensureUserIdentityUnique(
  query: (sql: string) => Promise<unknown> = async (sql) => {
    const { pool } = await import("../db");
    return pool.query(sql);
  },
): Promise<void> {
  await query(DEDUPE_USER_IDENTITY_SQL);
  await query(ENSURE_USER_IDENTITY_UNIQUE_SQL);
}
