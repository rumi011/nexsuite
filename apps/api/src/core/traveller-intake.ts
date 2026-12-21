import { createCipheriv, createHmac, randomBytes } from "node:crypto";
import { ServiceUnavailableException } from "@nestjs/common";

function intakeKey(name: string) {
  const configured = process.env[name];
  if (!configured || !/^[0-9a-f]{64}$/i.test(configured))
    throw new ServiceUnavailableException(
      "Secure Traveller intake is unavailable.",
    );
  return Buffer.from(configured, "hex");
}

export function protectTravellerIdentifiers(
  tenant: string,
  person: string,
  entries: { kind: string; value: string }[],
) {
  const encryptionKey = intakeKey("NEX_TRAVELLER_DOCUMENT_KEY");
  const lookupKey = intakeKey("NEX_TRAVELLER_LOOKUP_KEY");
  if (encryptionKey.equals(lookupKey))
    throw new ServiceUnavailableException(
      "Secure Traveller intake is unavailable.",
    );
  return entries.map(({ kind, value }) => {
    const normalized = value.toUpperCase();
    const nonce = randomBytes(12);
    const aad = JSON.stringify([1, tenant, person, kind]);
    const cipher = createCipheriv("aes-256-gcm", encryptionKey, nonce).setAAD(
      Buffer.from(aad),
    );
    const ciphertext = Buffer.concat([
      cipher.update(normalized, "utf8"),
      cipher.final(),
    ]);
    return {
      kind,
      keyVersion: 1,
      nonce: nonce.toString("hex"),
      tag: cipher.getAuthTag().toString("hex"),
      ciphertext: ciphertext.toString("hex"),
      lookup: createHmac("sha256", lookupKey)
        .update(JSON.stringify([1, tenant, kind, normalized]))
        .digest("hex"),
    };
  });
}
