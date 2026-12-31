import { describe, expect, it } from "vitest";
import { generateReference, normalizeName, normalizeReference, REFERENCE_ALPHABET } from "../../backend/src/postgres/delivery";

describe("Mail2Go delivery references", () => {
  it("are random, well-formed and free of look-alike characters", () => {
    const refs = Array.from({ length: 5000 }, generateReference);
    expect(new Set(refs).size).toBe(5000);
    for (const r of refs) expect(r).toMatch(/^M2G-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{8}$/);
    expect(REFERENCE_ALPHABET).not.toMatch(/[01ILO]/);
  });
  it("normalise what staff type or scan, and reject anything else", () => {
    expect(normalizeReference(" m2g-q7f4 k2n9 ")).toBe("M2G-Q7F4K2N9");
    expect(normalizeReference("M2GQ7F4K2N9")).toBe("M2G-Q7F4K2N9");
    for (const bad of ["", "Q7F4K2N9", "M2G-Q7F4K2N", "M2G-Q7F4K2N0", "MY8877665544"]) expect(normalizeReference(bad)).toBeNull();
  });
});

describe("exact-name normalisation (consistency only, never evidence)", () => {
  it("ignores case, spacing and punctuation — nothing fuzzier", () => {
    expect(normalizeName("  JASON   hope ")).toBe("jason hope");
    expect(normalizeName("Muhammad Amir.")).toBe(normalizeName("muhammad amir"));
    expect(normalizeName("Jason Hope")).not.toBe(normalizeName("Jason Hopes"));
    expect(normalizeName("Jason Hope")).not.toBe(normalizeName("Hope Jason"));
  });
});
