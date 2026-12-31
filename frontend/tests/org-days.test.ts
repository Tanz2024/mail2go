import { describe, expect, it } from "vitest";
import { orgDay, orgDayEnd, orgDayStart } from "@/lib/org-days";

describe("days in the organisation's time zone", () => {
  it("starts and ends the day there, not here", () => {
    expect(orgDay(new Date("2026-03-01T20:00:00Z"), "Asia/Kuala_Lumpur")).toBe("2026-03-02");
    expect(orgDayStart("2026-03-02", "Asia/Kuala_Lumpur").toISOString()).toBe("2026-03-01T16:00:00.000Z");
    expect(orgDayEnd("2026-03-02", "UTC").toISOString()).toBe("2026-03-02T23:59:59.999Z");
  });
  it("handles days on which the clocks change", () => {
    // New York: 8 March 2026 has 23 hours, 1 November 25.
    const hours = (day: string) => (orgDayEnd(day, "America/New_York").getTime() + 1 - orgDayStart(day, "America/New_York").getTime()) / 36e5;
    expect([hours("2026-03-08"), hours("2026-11-01"), hours("2026-06-01")]).toEqual([23, 25, 24]);
    expect(orgDayStart("2026-03-08", "America/New_York").toISOString()).toBe("2026-03-08T05:00:00.000Z");
  });
});
