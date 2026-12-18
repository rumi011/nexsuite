import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { hash, verify } from "@node-rs/argon2";

export const passwordOptions = {
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
};
export const hashPassword = (password: string) =>
  hash(password, passwordOptions);
export const verifyPassword = (encoded: string, password: string) =>
  verify(encoded, password);
export const opaqueToken = () => randomBytes(32).toString("base64url");
export const digest = (value: string) =>
  createHash("sha256").update(value).digest();
export function sealMfa(secret: Buffer, key: Buffer, id: string) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce).setAAD(
    Buffer.from("mfa:v1:" + id),
  );
  const ciphertext = Buffer.concat([cipher.update(secret), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]);
}
export function openMfa(value: Buffer, key: Buffer, id: string) {
  const decipher = createDecipheriv(
    "aes-256-gcm",
    key,
    value.subarray(0, 12),
  ).setAAD(Buffer.from("mfa:v1:" + id));
  decipher.setAuthTag(value.subarray(12, 28));
  return Buffer.concat([decipher.update(value.subarray(28)), decipher.final()]);
}
export function totp(secret: Buffer, counter: number) {
  const time = Buffer.alloc(8);
  time.writeBigUInt64BE(BigInt(counter));
  const mac = createHmac("sha1", secret).update(time).digest();
  const offset = mac[mac.length - 1]! & 15;
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1000000).padStart(
    6,
    "0",
  );
}
export function verifyTotp(
  secret: Buffer,
  code: string,
  seconds: number,
  last: number,
) {
  if (!/^\d{6}$/.test(code)) return null;
  const step = Math.floor(seconds / 30);
  for (const counter of [step, step - 1, step + 1]) {
    if (
      counter > last &&
      timingSafeEqual(Buffer.from(code), Buffer.from(totp(secret, counter)))
    )
      return counter;
  }
  return null;
}

export function base32(secret: Buffer) {
  const bits = Array.from(secret, (byte) =>
    byte.toString(2).padStart(8, "0"),
  ).join("");
  return (bits.match(/.{1,5}/g) ?? [])
    .map(
      (part) =>
        "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"[parseInt(part.padEnd(5, "0"), 2)],
    )
    .join("");
}
