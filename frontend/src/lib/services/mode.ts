/**
 * Which backend the shared `services` object talks to.
 * "mock" = the local demo store (/demo); "api" = the UniMail server (/staff, /student).
 */
export type ServiceMode = "mock" | "api";

let mode: ServiceMode = "mock";

export const getServiceMode = () => mode;
export const setServiceMode = (next: ServiceMode) => {
  mode = next;
};
