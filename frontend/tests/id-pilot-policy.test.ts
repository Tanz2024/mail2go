import { describe, expect, it } from "vitest";
import { exactPilotEmailAllowed } from "../../backend/src/config";

describe("Mail2Go ID exact-address pilot gate", () => {
  const allowed = new Set(["pilot@student.example.edu"]);

  it("accepts only the configured address, case-insensitively", () => {
    expect(exactPilotEmailAllowed(allowed, "PILOT@student.example.edu")).toBe(true);
    expect(exactPilotEmailAllowed(allowed, "other@student.example.edu")).toBe(false);
  });

  it("fails closed when no pilot list is configured", () => {
    expect(exactPilotEmailAllowed(new Set(), "any@student.example.edu")).toBe(false);
  });
});
