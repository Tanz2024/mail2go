import { DemoBar } from "@/components/demo/demo-bar";
import { DemoProvider } from "@/components/demo/demo-provider";
import { Toaster } from "@/components/demo/toast";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { demoDeploymentEnabled } from "./demo-config";

export default async function DemoLayout({ children }: { children: React.ReactNode }) {
  await connection(); // read the switch when the page is requested, not when the app is built
  if (!demoDeploymentEnabled()) notFound();
  return (
    <>
      <DemoBar />
      <Toaster />
      <DemoProvider>{children}</DemoProvider>
    </>
  );
}
