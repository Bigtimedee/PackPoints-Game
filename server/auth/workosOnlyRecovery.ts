/**
 * A WorkOS-only account can sign in after password reset.
 * Reset already inserts a local credential when the account has none
 * (`applyVerifiedPasswordReset`). It keeps the same user id.
 * It does not attach the account to a different row that shares the email.
 */
export const WORKOS_ONLY_COUNT_SQL = `
SELECT COUNT(*)::int AS n
FROM users u
WHERE u.workos_user_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM local_credentials lc WHERE lc.user_id = u.id
  )
`;

export function isWorkosOnlyAccount(account: {
  workosUserId: string | null;
  localCredentialCount: number;
}): boolean {
  return account.workosUserId != null && account.workosUserId !== "" && account.localCredentialCount === 0;
}
