import { createHmac, timingSafeEqual } from "node:crypto";

export interface SignedDownloadToken {
  tenantId: string;
  objectKey: string;
  expiresAtMs: number;
  signature: string;
}

export function createSignedObjectUrl(
  tenantId: string,
  objectKey: string,
  ttlSeconds: number,
  signingKey: Buffer,
  nowMs = Date.now(),
): string {
  if (!objectKey.startsWith(`tenants/${tenantId}/`)) {
    throw new Error("OBJECT_SCOPE_VIOLATION");
  }
  if (!Number.isInteger(ttlSeconds) || ttlSeconds < 1 || ttlSeconds > 900) {
    throw new Error("INVALID_SIGNED_URL_TTL");
  }
  const expiresAtMs = nowMs + ttlSeconds * 1000;
  const payload = `${tenantId}\n${objectKey}\n${expiresAtMs}`;
  const sig = createHmac("sha256", signingKey).update(payload).digest("hex");
  const params = new URLSearchParams({
    tenant: tenantId,
    key: objectKey,
    exp: String(expiresAtMs),
    sig,
  });
  return `/api/v1/storage/download?${params.toString()}`;
}

export function verifySignedObjectUrl(
  urlPath: string,
  expectedTenantId: string,
  signingKey: Buffer,
  nowMs = Date.now(),
): { tenantId: string; objectKey: string } {
  const parsed = new URL(urlPath, "http://127.0.0.1");
  const tenantId = parsed.searchParams.get("tenant") ?? "";
  const objectKey = parsed.searchParams.get("key") ?? "";
  const exp = Number(parsed.searchParams.get("exp") ?? "0");
  const sig = parsed.searchParams.get("sig") ?? "";

  if (!tenantId || tenantId !== expectedTenantId) {
    throw new Error("CROSS_TENANT_STORAGE_DENIED");
  }
  if (!objectKey.startsWith(`tenants/${expectedTenantId}/`)) {
    throw new Error("OBJECT_PREFIX_DENIED");
  }
  if (!Number.isFinite(exp) || nowMs >= exp) {
    throw new Error("SIGNED_URL_EXPIRED");
  }
  const expectedSig = createHmac("sha256", signingKey)
    .update(`${tenantId}\n${objectKey}\n${exp}`)
    .digest("hex");
  const a = Buffer.from(sig, "utf8");
  const b = Buffer.from(expectedSig, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    throw new Error("SIGNED_URL_TAMPERED");
  }
  return { tenantId, objectKey };
}

export function extractTrustedHost(
  hostHeader: string | undefined,
  forwardedHostHeader: string | undefined,
  trustProxy: boolean,
): string | null {
  // Never trust X-Forwarded-Host unless behind an explicitly trusted proxy
  const raw = trustProxy ? (forwardedHostHeader ?? hostHeader) : hostHeader;
  if (!raw) return null;
  const normalized = raw.split(",")[0]?.trim().toLowerCase().split(":")[0];
  return normalized || null;
}
