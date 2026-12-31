import { Suspense } from "react";
import { LoginScreen } from "@/components/auth/login-screen";

export default function StaffLoginPage() {
  return <Suspense><LoginScreen role="staff" /></Suspense>;
}
