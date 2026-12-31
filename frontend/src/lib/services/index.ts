import { createApiServices } from "./api";
import { createMockServices } from "./mock";
import { getServiceMode } from "./mode";
import type { UniMailServices } from "./types";

const backends: Record<ReturnType<typeof getServiceMode>, UniMailServices> = {
  mock: createMockServices(),
  api: createApiServices(),
};

/**
 * Service locator. UI code imports `services` and never changes: /demo runs
 * against the local mock store, /staff and /student against the UniMail API
 * (selected by `ApiProvider`).
 */
export const services: UniMailServices = {
  get parcels() { return backends[getServiceMode()].parcels; },
  get students() { return backends[getServiceMode()].students; },
  get storage() { return backends[getServiceMode()].storage; },
  get notifications() { return backends[getServiceMode()].notifications; },
  get pickup() { return backends[getServiceMode()].pickup; },
  get proxy() { return backends[getServiceMode()].proxy; },
};
export type * from "./types";
