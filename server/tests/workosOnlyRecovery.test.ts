import { describe, expect, it } from "vitest";
import { applyVerifiedPasswordReset } from "../auth/passwordResetApply";
import { isWorkosOnlyAccount, WORKOS_ONLY_COUNT_SQL } from "../auth/workosOnlyRecovery";

describe("WorkOS-only recovery", () => {
  it("counts accounts whose only identity is WorkOS", () => {
    expect(isWorkosOnlyAccount({ workosUserId: "wos_1", localCredentialCount: 0 })).toBe(true);
    expect(isWorkosOnlyAccount({ workosUserId: "wos_1", localCredentialCount: 1 })).toBe(false);
    expect(isWorkosOnlyAccount({ workosUserId: null, localCredentialCount: 0 })).toBe(false);
    expect(WORKOS_ONLY_COUNT_SQL).toContain("workos_user_id IS NOT NULL");
    expect(WORKOS_ONLY_COUNT_SQL).toContain("local_credentials");
  });

  it("password reset creates the local credential on that same account", async () => {
    const inserted: Array<{ userId: string; passwordHash: string }> = [];
    await applyVerifiedPasswordReset({
      userId: "user-workos-only",
      password: "new-password",
      hashPassword: async () => "hash-1",
      verifyPassword: async (_password, hash) => hash === "hash-1",
      listCredentials: async () => inserted.map((row, i) => ({ id: String(i), passwordHash: row.passwordHash })),
      updateAll: async () => 0,
      insertCredential: async (userId, passwordHash) => {
        inserted.push({ userId, passwordHash });
      },
    });
    expect(inserted).toEqual([{ userId: "user-workos-only", passwordHash: "hash-1" }]);
  });
});
