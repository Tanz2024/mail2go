import { describe, expect, it } from "vitest";
import { demoGoogleEmailKind, exactPilotEmailAllowed } from "../../backend/src/config";

describe("demo Google policy", () => {
  it("uses exact normalized addresses only", () => {
    expect(exactPilotEmailAllowed(new Set(["elis@example.com"]), " ELIS@EXAMPLE.COM ")).toBe(true);
    expect(exactPilotEmailAllowed(new Set(["elis@example.com"]), "other@example.com")).toBe(false);
  });

  it("does not classify personal addresses unless explicitly configured", () => {
    expect(demoGoogleEmailKind("unknown@gmail.com")).toBeNull();
  });
});
