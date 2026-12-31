import { describe, expect, it } from "vitest";
import { generateOtp, hashOtp, limitKey, openOtp, otpMatches, sealOtp } from "../../backend/src/otp-crypto";
import { classifyAddress } from "../../backend/src/postgres/otp";
import { checkEnvironment } from "../../backend/src/postgres/readiness";

const binding = { challengeId: "otp_a", identityId: "elig_1", purpose: "sign_in" };

describe("email sign-in codes", () => {
  it("are six random digits", () => {
    const codes = Array.from({ length: 500 }, generateOtp);
    expect(codes.every((c) => /^[0-9]{6}$/.test(c))).toBe(true);
    expect(new Set(codes).size).toBeGreaterThan(490);
  });

  it("are stored only as a keyed hash bound to challenge, identity and purpose", () => {
    const h = hashOtp("123456", binding);
    expect(h).not.toContain("123456");
    expect(otpMatches("123456", h, binding)).toBe(true);
    expect(otpMatches("123457", h, binding)).toBe(false);
    expect(otpMatches("123456", h, { ...binding, challengeId: "otp_b" })).toBe(false);
    expect(otpMatches("123456", h, { ...binding, identityId: "elig_2" })).toBe(false);
    expect(otpMatches("123456", h, { ...binding, purpose: "other" })).toBe(false);
  });

  it("travel through the outbox only as ciphertext tied to their challenge", () => {
    const sealed = sealOtp("654321", "otp_a");
    expect(sealed).not.toContain("654321");
    expect(openOtp(sealed, "otp_a")).toBe("654321");
    expect(() => openOtp(sealed, "otp_b")).toThrow();
  });

  it("use keyed, non-reversible throttle keys", () => {
    expect(limitKey("email", "a@example.edu")).toMatch(/^[0-9a-f]{64}$/);
    expect(limitKey("email", "a@example.edu")).not.toBe(limitKey("ip", "a@example.edu"));
  });
});

describe("address rules (lookup keys only — never proof of eligibility)", () => {
  it("takes the student number from a student address and catches a mismatched typed id", () => {
    expect(classifyAddress(" 2024123456@student.example.edu ")).toMatchObject({ type: "student", number: "2024123456", email: "2024123456@student.example.edu", mismatch: false });
    expect(classifyAddress("2024123456@student.example.edu", "2024999999")).toMatchObject({ type: "student", mismatch: true });
  });

  it("needs a staff id for a staff address", () => {
    expect(classifyAddress("alice@example.edu")).toEqual({ type: null, reason: "staff_id_required" });
    expect(classifyAddress("alice@example.edu", " stf-001 ")).toMatchObject({ type: "staff", number: "STF-001" });
    expect(classifyAddress("alice@example.edu", "<script>")).toEqual({ type: null, reason: "format" });
  });

  it("rejects other domains and look-alikes", () => {
    for (const e of ["a@gmail.com", "2024123456@student.example.edu.evil.com", "a@evil-example.edu", "a@fake.student.example.edu"]) expect(classifyAddress(e, "X123").type).toBeNull();
  });
});

describe("readiness", () => {
  const base = { NODE_ENV: "production", UNIMAIL_OTP_ENABLED: "true", UNIMAIL_MAIL_TRANSPORT: "resend" };
  it("blocks email codes without a strong secret or a university", () => {
    const f = checkEnvironment(base);
    expect(f.find((x) => x.check === "OTP secret")?.level).toBe("FAIL");
    expect(f.find((x) => x.check === "OTP university")?.level).toBe("FAIL");
  });
  it("passes with a secret, a university and a real transport", () => {
    const f = checkEnvironment({ ...base, UNIMAIL_OTP_SECRET: "x".repeat(40), UNIMAIL_REGISTRATION_UNIVERSITY_ID: "uni" });
    expect(f.filter((x) => x.check.startsWith("OTP") && x.level === "FAIL")).toEqual([]);
  });
});
