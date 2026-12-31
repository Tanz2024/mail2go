import { terms } from "@/lib/organization";
import { Suspense } from "react";
import { LoginScreen } from "@/components/auth/login-screen";

export const metadata = {
  title: "Sign in",
  description: terms("Sign in to Mail2Go to view your campus parcel status and pickup QR code."),
  robots: { index: false, follow: false },
};

export default function LoginPage() {
  return <Suspense><LoginScreen /></Suspense>;
}
