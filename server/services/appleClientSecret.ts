import { importPKCS8, SignJWT } from "jose";

let cached: { token: string; expiresAt: number } | null = null;

export function normalizeApplePrivateKey(raw: string): string {
  return raw.includes("\\n") ? raw.replace(/\\n/g, "\n") : raw;
}

/** ES256 client secret. Cached for about an hour. Apple accepts up to 180 days. */
export async function appleClientSecret(now = Date.now(), env: NodeJS.ProcessEnv = process.env): Promise<string> {
  if (cached && cached.expiresAt > now + 60_000) return cached.token;
  const teamId = env.APPLE_TEAM_ID || "";
  const servicesId = env.APPLE_SERVICES_ID || "";
  const keyId = env.APPLE_KEY_ID || "";
  const privateKey = env.APPLE_PRIVATE_KEY || "";
  if (!teamId || !servicesId || !keyId || !privateKey) throw new Error("Apple OAuth is not configured");
  const key = await importPKCS8(normalizeApplePrivateKey(privateKey), "ES256");
  const issued = Math.floor(now / 1000);
  const expires = issued + 60 * 60;
  const token = await new SignJWT({})
    .setProtectedHeader({ alg: "ES256", kid: keyId })
    .setIssuer(teamId)
    .setSubject(servicesId)
    .setAudience("https://appleid.apple.com")
    .setIssuedAt(issued)
    .setExpirationTime(expires)
    .sign(key);
  cached = { token, expiresAt: expires * 1000 };
  return token;
}

export function resetAppleClientSecretForTests(): void {
  cached = null;
}
