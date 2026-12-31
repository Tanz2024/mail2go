import { describe, expect, it } from "vitest";
import { demoDashboardPath } from "../src/app/demo/login/demo-role";

describe("authenticated demo dashboard routing", () => {
  it("uses the API-backed student and staff routes", () => {
    expect(demoDashboardPath("student")).toBe("/student");
    expect(demoDashboardPath("staff")).toBe("/staff");
    expect(demoDashboardPath("student")).not.toContain("/demo/");
    expect(demoDashboardPath("staff")).not.toContain("/demo/");
  });
});
