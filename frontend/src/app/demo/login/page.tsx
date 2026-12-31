import { redirect } from "next/navigation";

export default async function DemoLoginPage({ searchParams }: { searchParams: Promise<{ role?: string; lang?: string }> }) {
  const params = await searchParams;
  const destination = params.role === "staff" ? "/staff/login" : "/student/login";
  redirect(destination);
}
