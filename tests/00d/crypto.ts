import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
} from "node:crypto";

export interface KeyRing {
  currentKeyVersion: number;
  keks: Map<number, Buffer>; // 32-byte KEKs keyed by version
  searchMasterKey: Buffer; // 32-byte search master key, strictly separate from KEKs
}

export interface EncryptedField {
  ciphertext: Buffer;
  nonce: Buffer;
  authTag: Buffer;
  keyVersion: number;
  wrappedDek: Buffer;
}

export interface IdentityContext {
  tenantId: string;
  recordId: string;
  fieldName: string;
}

export class CryptoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CryptoError";
  }
}

function buildAad(ctx: IdentityContext, keyVersion: number): Buffer {
  return Buffer.from(
    `${ctx.tenantId}:${ctx.recordId}:${ctx.fieldName}:v${keyVersion}`,
    "utf8",
  );
}

function wrapDek(dek: Buffer, kek: Buffer, aad: Buffer): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", kek, iv);
  cipher.setAAD(aad);
  const enc = Buffer.concat([cipher.update(dek), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, enc]);
}

function unwrapDek(wrapped: Buffer, kek: Buffer, aad: Buffer): Buffer {
  if (wrapped.length < 28 + 32) {
    throw new CryptoError("Invalid wrapped DEK length");
  }
  const iv = wrapped.subarray(0, 12);
  const tag = wrapped.subarray(12, 28);
  const enc = wrapped.subarray(28);
  const decipher = createDecipheriv("aes-256-gcm", kek, iv);
  decipher.setAAD(aad);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(enc), decipher.final()]);
}

export function encryptSensitiveField(
  plaintext: string,
  ctx: IdentityContext,
  ring: KeyRing,
): EncryptedField {
  if (!plaintext || plaintext.trim().length === 0) {
    throw new CryptoError("Cannot encrypt empty sensitive value");
  }
  const keyVersion = ring.currentKeyVersion;
  const kek = ring.keks.get(keyVersion);
  if (!kek || kek.length !== 32) {
    throw new CryptoError(`Missing or invalid KEK for version ${keyVersion}`);
  }
  try {
    const dek = randomBytes(32);
    const nonce = randomBytes(12);
    const aad = buildAad(ctx, keyVersion);
    const cipher = createCipheriv("aes-256-gcm", dek, nonce);
    cipher.setAAD(aad);
    const ciphertext = Buffer.concat([
      cipher.update(plaintext, "utf8"),
      cipher.final(),
    ]);
    const authTag = cipher.getAuthTag();
    const wrappedDek = wrapDek(dek, kek, aad);
    dek.fill(0);
    return { ciphertext, nonce, authTag, keyVersion, wrappedDek };
  } catch {
    throw new CryptoError("Field encryption failed");
  }
}

export function decryptSensitiveField(
  encrypted: EncryptedField,
  ctx: IdentityContext,
  ring: KeyRing,
): string {
  const kek = ring.keks.get(encrypted.keyVersion);
  if (!kek || kek.length !== 32) {
    throw new CryptoError(
      `Unavailable KEK for key version ${encrypted.keyVersion}`,
    );
  }
  if (encrypted.nonce.length !== 12 || encrypted.authTag.length !== 16) {
    throw new CryptoError("Invalid nonce or authentication tag length");
  }
  try {
    const aad = buildAad(ctx, encrypted.keyVersion);
    const dek = unwrapDek(encrypted.wrappedDek, kek, aad);
    try {
      const decipher = createDecipheriv("aes-256-gcm", dek, encrypted.nonce);
      decipher.setAAD(aad);
      decipher.setAuthTag(encrypted.authTag);
      const plain = Buffer.concat([
        decipher.update(encrypted.ciphertext),
        decipher.final(),
      ]);
      return plain.toString("utf8");
    } finally {
      dek.fill(0);
    }
  } catch {
    // Never include plaintext or ciphertext details in errors
    throw new CryptoError("Field decryption or authentication failed");
  }
}

export function rotateSensitiveField(
  encrypted: EncryptedField,
  ctx: IdentityContext,
  ring: KeyRing,
): EncryptedField {
  const plaintext = decryptSensitiveField(encrypted, ctx, ring);
  return encryptSensitiveField(plaintext, ctx, ring);
}

export function normalizeDocumentValue(
  docType: "passport" | "nid",
  value: string,
  issuingCountry = "",
): string {
  const normalizedNum = value.replace(/[\s-]+/g, "").toUpperCase();
  const normalizedCountry =
    docType === "passport" ? issuingCountry.trim().toUpperCase() : "";
  return `${docType}|${normalizedCountry}|${normalizedNum}`;
}

export function computeBlindIndex(
  tenantId: string,
  docType: "passport" | "nid",
  value: string,
  issuingCountry: string,
  searchMasterKey: Buffer,
  indexVersion = 1,
): Buffer {
  if (searchMasterKey.length !== 32) {
    throw new CryptoError("Invalid search master key");
  }
  // Derive a tenant-scoped search key from the dedicated search master key (never the KEK)
  const tenantSearchKey = createHmac("sha256", searchMasterKey)
    .update(`tenant-search:v${indexVersion}:${tenantId}`)
    .digest();
  const normalized = normalizeDocumentValue(docType, value, issuingCountry);
  return createHmac("sha256", tenantSearchKey).update(normalized).digest();
}
