import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { config } from "./config";

/**
 * Keys for the email sign-in code (one secret, separate derived keys per use):
 * - code hashes at rest are HMACs bound to the challenge, identity and purpose;
 * - rate-limit keys are HMACs, so the database never holds raw addresses or ids for throttling;
 * - the outbox holds the code only as AES-256-GCM ciphertext until the worker sends it.
 */

export const OTP_PLACEHOLDER = "{{MAIL2GO_OTP}}";

export function otpSecretUsable(secret = config.otp.secret) { return !!secret && secret.length >= 32; }

function key(label: string) {
  if (!otpSecretUsable()) throw new Error("UNIMAIL_OTP_SECRET is missing or shorter than 32 characters.");
  return Buffer.from(hkdfSync("sha256", Buffer.from(config.otp.secret!, "utf8"), Buffer.alloc(0), Buffer.from(`mail2go-otp:${label}`), 32));
}

/** Uniform six-digit code from the CSPRNG. */
export const generateOtp = () => randomInt(0, 1_000_000).toString().padStart(6, "0");

export function hashOtp(code: string, binding: { challengeId: string; identityId: string; purpose: string }) {
  return createHmac("sha256", key("code")).update(`${binding.challengeId}\n${binding.identityId}\n${binding.purpose}\n${code}`).digest("hex");
}

export function otpMatches(code: string, storedHash: string, binding: { challengeId: string; identityId: string; purpose: string }) {
  const actual = Buffer.from(hashOtp(code, binding), "hex"), expected = Buffer.from(storedHash, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** Keyed hash for throttling keys (identity, address, source IP). */
export const limitKey = (kind: string, value: string) => createHmac("sha256", key("limit")).update(`${kind}:${value}`).digest("hex");

export function sealOtp(code: string, aad: string) {
  const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", key("outbox"), iv);
  cipher.setAAD(Buffer.from(aad));
  const body = Buffer.concat([cipher.update(code, "utf8"), cipher.final()]);
  return `v1.${iv.toString("base64url")}.${body.toString("base64url")}.${cipher.getAuthTag().toString("base64url")}`;
}

export function openOtp(sealed: string, aad: string) {
  const [v, iv, body, tag] = sealed.split(".");
  if (v !== "v1" || !iv || !body || !tag) throw new Error("Unsupported OTP ciphertext.");
  const decipher = createDecipheriv("aes-256-gcm", key("outbox"), Buffer.from(iv, "base64url"));
  decipher.setAAD(Buffer.from(aad));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(body, "base64url")), decipher.final()]).toString("utf8");
}
