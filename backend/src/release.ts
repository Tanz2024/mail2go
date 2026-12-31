import { readFileSync } from "node:fs";
import { join } from "node:path";

/** Non-secret release identity written by the deployment pipeline. */
export function releaseSha() {
  try {
    const value = readFileSync(join(process.cwd(), "RELEASE_SHA"), "utf8").trim();
    return /^[0-9a-f]{40}$/i.test(value) ? value.toLowerCase() : "unknown";
  } catch { return "unknown"; }
}
