"use client";

import { terms } from "@/lib/organization";
import Link from "next/link";
import { useDemoStore } from "@/lib/demo/store";

export default function DemoControl() {
  const reset = useDemoStore((s) => s.reset);
  return <main className="mx-auto max-w-2xl px-5 py-12"><p className="text-sm font-medium text-brand-2">Competition controls</p><h1 className="mt-2 text-3xl font-semibold tracking-tight">Choose a demo surface</h1><p className="mt-2 text-muted">{terms("These controls are for presenters and testers. They are not part of the student or staff applications.")}</p><div className="mt-8 grid gap-3 sm:grid-cols-2"><Link href="/demo/student" className="rounded-2xl border border-line bg-surface p-5"><span className="font-semibold">{terms("Open student view")}</span><span className="mt-1 block text-sm text-muted">Check readiness and show a pickup QR.</span></Link><Link href="/demo/staff" className="rounded-2xl border border-line bg-surface p-5"><span className="font-semibold">Open staff view</span><span className="mt-1 block text-sm text-muted">Register, prepare, scan, and hand over parcels.</span></Link></div><div className="mt-8 border-t border-line pt-6"><button type="button" onClick={reset} className="rounded-xl bg-accent px-4 py-2.5 text-sm font-semibold text-ink">Reset demo data</button></div></main>;
}
