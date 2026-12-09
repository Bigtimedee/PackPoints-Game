/**
 * Staff QA plays through a published set. The free daily cap stays in force
 * for every account that is not isAdmin.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const users = vi.hoisted(() => ({ getUser: vi.fn() }));

vi.mock("../db", () => ({
  db: {
    select: () => ({
      from: () => ({
        where: async () => [{ total: 5 }],
      }),
    }),
  },
  pool: {},
}));

vi.mock("../storage", () => ({
  storage: {
    getUser: (...args: unknown[]) => users.getUser(...args),
    hasEntitlement: async () => false,
  },
}));

import { quotaService } from "../services/quotaService";

describe("admin daily match quota", () => {
  beforeEach(() => {
    users.getUser.mockReset();
  });

  it("lets an admin start another match after the free daily cap", async () => {
    users.getUser.mockResolvedValue({ isAdmin: true });
    const result = await quotaService.checkQuota("admin-user", "solo");
    expect(result.allowed).toBe(true);
    expect(result.dailyUsed).toBe(5);
    expect(result.reason).toBeUndefined();
  });

  it("still stops a non-admin at five matches", async () => {
    users.getUser.mockResolvedValue({ isAdmin: false });
    const result = await quotaService.checkQuota("player", "solo");
    expect(result.allowed).toBe(false);
    expect(result.dailyLimit).toBe(5);
    expect(result.reason).toBe("Daily limit of 5 matches reached");
  });

  it("does not treat a missing user as an admin", async () => {
    users.getUser.mockResolvedValue(undefined);
    const result = await quotaService.checkQuota("missing", "solo");
    expect(result.allowed).toBe(false);
    expect(result.reason).toBe("Daily limit of 5 matches reached");
  });
});
