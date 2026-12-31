/** Server-only deployment gate. Production must never expose demo routes. */
export function demoDeploymentEnabled(value = process.env.UNIMAIL_DEMO_DEPLOYMENT) {
  return value === "true";
}
