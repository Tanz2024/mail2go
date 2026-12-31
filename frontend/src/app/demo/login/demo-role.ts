export type DemoRole = "student" | "staff";

export function demoDashboardPath(role: DemoRole) {
  return role === "staff" ? "/staff" : "/student";
}
