import { redirect } from "next/navigation";

/** Retired: there is one passwordless sign-in. Accounts are set up automatically on first sign-in. */
export default function RetiredAuthPage() { redirect("/login"); }
