import type { EngineContext } from "@/lib/domain/engine";
import { createSeedData, DEMO_STAFF_ID } from "@/lib/demo/seed";

export const NOW = new Date("2026-10-11T10:00:00.000Z");

export function testCtx(): EngineContext {
  let n = 0;
  let c = 0;
  return {
    now: () => NOW,
    id: (prefix) => `${prefix}-t${++n}`,
    code: () => `UM-TEST-${String(++c).padStart(4, "0")}`,
    actorId: DEMO_STAFF_ID,
  };
}

export const seed = () => createSeedData(NOW);

export const ALL_CHECKS = { studentConfirmed: true, locationConfirmed: true, physicallyPresent: true };
