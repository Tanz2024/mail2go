import { describe, expect, it } from "vitest";
import { demoDeploymentEnabled } from "../src/app/demo/demo-config";

describe("demo deployment isolation", () => {
  it("keeps demo routes disabled unless the deployment explicitly opts in", () => {
    expect(demoDeploymentEnabled(undefined)).toBe(false);
    expect(demoDeploymentEnabled("false")).toBe(false);
    expect(demoDeploymentEnabled("true")).toBe(true);
  });
});
