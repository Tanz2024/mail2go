import { Suspense } from "react";
import { LoginScreen } from "@/components/auth/login-screen";

export default function StudentLoginPage() {
  return <Suspense><LoginScreen role="student" /></Suspense>;
}
