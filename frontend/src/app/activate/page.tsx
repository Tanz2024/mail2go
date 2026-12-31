import { Suspense } from "react";
import { PasswordResetScreen } from "@/components/auth/password-reset-screen";
export default function ActivateAccountPage() { return <Suspense><PasswordResetScreen confirm activate /></Suspense>; }
