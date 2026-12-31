"use client";

import { ArrowRightIcon, CheckIcon, CopyIcon, FootprintsIcon, ShieldCheckIcon, SparkleIcon, TimerIcon, XIcon } from "@phosphor-icons/react";
import Link from "next/link";
import { useState } from "react";
import { Card } from "@/components/ui/card";
import { DemoBadge } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/form";
import { cn } from "@/lib/cn";

type Step = { text: string; studentWaits: boolean };

const TRADITIONAL: Step[] = [
  { text: "Courier delivers; student sees “delivered” and walks over", studentWaits: false },
  { text: "Parcel not yet sorted — student told to come back", studentWaits: true },
  { text: "Student returns and queues at the counter", studentWaits: true },
  { text: "Staff search paper/spreadsheet records", studentWaits: true },
  { text: "Staff search the storage area for the parcel", studentWaits: true },
  { text: "Parcel handed over", studentWaits: false },
];
const UNIMAIL: Step[] = [
  { text: "Parcel registered and matched to a student", studentWaits: false },
  { text: "Shelf suggested and recorded", studentWaits: false },
  { text: "Staff verify readiness → student notified", studentWaits: false },
  { text: "Student shows QR; code verified instantly", studentWaits: true },
  { text: "Exact shelf displayed — no searching", studentWaits: false },
  { text: "ID checked, handover confirmed", studentWaits: false },
];

const METRICS = [
  { key: "lookup", label: "Average lookup time (seconds)", hint: "From code/name given → parcel location known" },
  { key: "handover", label: "Average handover time (seconds)", hint: "From student reaching the counter → parcel in hand" },
  { key: "failed", label: "Failed collection visits (per 100 visits)", hint: "Student arrived but parcel not ready / not found" },
  { key: "throughput", label: "Parcels processed per hour", hint: "Registered + shelved, per staff member" },
];

function Flow({ title, steps, tone }: { title: string; steps: Step[]; tone: "old" | "new" }) {
  const waits = steps.filter((s) => s.studentWaits).length;
  return (
    <Card className={cn("p-6", tone === "new" && "border-brand/30")}>
      <div className="flex items-center justify-between">
        <h3 className="font-semibold">{title}</h3>
        <span className={cn("rounded-full px-2.5 py-1 text-xs font-semibold", tone === "new" ? "bg-success-bg text-brand" : "bg-danger-bg text-brand")}>
          {waits} step{waits === 1 ? "" : "s"} where the student waits
        </span>
      </div>
      <ol className="mt-5 space-y-2.5">
        {steps.map((s, i) => (
          <li key={s.text} className="flex items-start gap-3 text-sm">
            <span className={cn("grid size-6 shrink-0 place-items-center rounded-full text-xs font-semibold", tone === "new" ? "bg-brand text-white" : "bg-ink/10 text-ink")}>
              {i + 1}
            </span>
            <span className="flex-1 pt-0.5">{s.text}</span>
            {s.studentWaits && <FootprintsIcon className="mt-0.5 size-4 shrink-0 text-brand" aria-label="Student waiting" />}
          </li>
        ))}
      </ol>
    </Card>
  );
}

export default function Presentation() {
  const [vals, setVals] = useState<Record<string, { base: string; pilot: string }>>({});
  const [copied, setCopied] = useState(false);
  const csv = () =>
    ["Metric,Baseline,UniMail pilot", ...METRICS.map((m) => `"${m.label}",${vals[m.key]?.base ?? ""},${vals[m.key]?.pilot ?? ""}`)].join("\n");

  return (
    <main className="mx-auto max-w-5xl space-y-20 px-5 py-12">
      <section>
        <DemoBadge>Competition overview</DemoBadge>
        <h1 className="mt-4 text-4xl font-semibold tracking-tight sm:text-5xl">UniMail — Smart Campus Parcel Management</h1>
        <p className="mt-4 max-w-2xl text-lg text-muted">
          Students should only walk to the parcel centre when their parcel is verified ready. UniMail connects that confirmation to
          notifications and fast QR pickup.
        </p>
      </section>

      <section>
        <h2 className="text-2xl font-semibold tracking-tight">Three innovations</h2>
        <div className="mt-5 grid gap-4 md:grid-cols-3">
          {[
            { icon: ShieldCheckIcon, t: "Verified Parcel Readiness", b: "“Ready” requires three staff confirmations. Before that, the student is explicitly told not to visit." },
            { icon: SparkleIcon, t: "Smart Storage Assistance", b: "Deterministic shelf rules: free, fits, minimal waste, same rack as student's other parcels, waist-height. Every suggestion explains itself." },
            { icon: TimerIcon, t: "Operational Efficiency", b: "Fewer student-waiting steps by design, plus a measurement template to verify gains in a real pilot." },
          ].map((f) => (
            <Card key={f.t} className="p-6">
              <f.icon className="size-6 text-brand-2" aria-hidden />
              <p className="mt-4 font-semibold">{f.t}</p>
              <p className="mt-1 text-sm text-muted">{f.b}</p>
            </Card>
          ))}
        </div>
      </section>

      <section>
        <h2 className="text-2xl font-semibold tracking-tight">Workflow comparison</h2>
        <p className="mt-1 text-muted">Step structure is derived from the workflows themselves — no timings are claimed.</p>
        <div className="mt-5 grid gap-4 md:grid-cols-2">
          <Flow title="Traditional workflow" steps={TRADITIONAL} tone="old" />
          <Flow title="UniMail workflow" steps={UNIMAIL} tone="new" />
        </div>

        <Card className="mt-4 p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold">Where staff time goes at the counter</h3>
            <span className="rounded-full bg-accent/20 px-2.5 py-1 text-xs font-semibold text-[#6b4f00]">Illustrative only — not measured data</span>
          </div>
          <p className="mt-1 text-sm text-muted">Bar lengths show which activities exist in each flow, not real durations. Replace with pilot measurements.</p>
          <div className="mt-5 space-y-4 text-sm">
            {[
              { label: "Traditional", parts: [["Record search", 35, "bg-ink/30"], ["Shelf search", 40, "bg-ink/20"], ["ID + handover", 25, "bg-ink/10"]] },
              { label: "UniMail", parts: [["QR verify", 10, "bg-brand"], ["Go to shown shelf", 20, "bg-brand-2"], ["ID + handover", 25, "bg-accent"]] },
            ].map((row) => (
              <div key={row.label}>
                <p className="mb-1.5 font-medium">{row.label}</p>
                <div className="flex h-8 w-full overflow-hidden rounded-lg bg-bg" role="img" aria-label={`${row.label}: ${row.parts.map((p) => p[0]).join(", ")} (illustrative)`}>
                  {row.parts.map(([l, w, c]) => (
                    <div key={l as string} className={cn("flex items-center overflow-hidden whitespace-nowrap px-2 text-[11px] font-medium", c as string, (c as string).includes("ink") ? "text-ink" : (c as string) === "bg-accent" ? "text-ink" : "text-white")} style={{ width: `${w}%` }}>
                      {l as string}
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </Card>
      </section>

      <section>
        <h2 className="text-2xl font-semibold tracking-tight">Measurement template</h2>
        <p className="mt-1 text-muted">Record a baseline week, then a UniMail pilot week. Only these numbers can prove UniMail is faster.</p>
        <Card className="mt-5 overflow-x-auto">
          <table className="w-full min-w-[560px] text-sm">
            <thead className="bg-bg text-left text-xs uppercase tracking-wide text-muted">
              <tr>
                <th scope="col" className="px-4 py-3 font-medium">Metric</th>
                <th scope="col" className="w-32 px-4 py-3 font-medium">Baseline</th>
                <th scope="col" className="w-32 px-4 py-3 font-medium">UniMail pilot</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {METRICS.map((m) => (
                <tr key={m.key}>
                  <td className="px-4 py-3">
                    <p className="font-medium">{m.label}</p>
                    <p className="text-xs text-muted">{m.hint}</p>
                  </td>
                  {(["base", "pilot"] as const).map((k) => (
                    <td key={k} className="px-4 py-3">
                      <Input
                        aria-label={`${m.label} — ${k === "base" ? "baseline" : "pilot"}`}
                        inputMode="decimal"
                        className="h-9"
                        placeholder="—"
                        value={vals[m.key]?.[k] ?? ""}
                        onChange={(e) => setVals((v) => ({ ...v, [m.key]: { base: v[m.key]?.base ?? "", pilot: v[m.key]?.pilot ?? "", [k]: e.target.value } }))}
                      />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
        <Button
          variant="secondary"
          size="sm"
          className="mt-3"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(csv());
              setCopied(true);
              setTimeout(() => setCopied(false), 2000);
            } catch {
              /* clipboard unavailable */
            }
          }}
        >
          {copied ? <CheckIcon className="size-4" aria-hidden /> : <CopyIcon className="size-4" aria-hidden />} {copied ? "Copied" : "Copy as CSV"}
        </Button>
      </section>

      <section>
        <h2 className="text-2xl font-semibold tracking-tight">Live demo script</h2>
        <ol className="mt-5 grid gap-3 sm:grid-cols-2">
          {[
            ["A · Not ready", "Student home shows “Processing — please don't visit yet”. QR disabled.", "/demo/student"],
            ["B · Mark ready", "Staff → Parcels → MY123456789 → tick 3 checks → Mark ready. Demo email appears.", "/demo/staff/parcels?id=p-001"],
            ["C · Collection", "Student opens QR. Staff → Scan → simulate Aina's code → ID check → Confirm.", "/demo/staff/scan"],
            ["D · Re-use blocked", "Scan the same code again → “This parcel has already been collected.”", "/demo/staff/scan"],
            ["E · Smart storage", "Staff → Register → pick Aina → suggested shelf with reasons; override if you like.", "/demo/staff/register"],
            ["F · Reset", "“Reset demo” in the top bar restores every fictional record.", "/demo/student"],
          ].map(([t, b, href]) => (
            <li key={t}>
              <Link href={href} className="block h-full rounded-2xl border border-line bg-surface p-5 transition hover:shadow-md">
                <p className="flex items-center justify-between font-semibold">
                  {t} <ArrowRightIcon className="size-4 text-muted" aria-hidden />
                </p>
                <p className="mt-1 text-sm text-muted">{b}</p>
              </Link>
            </li>
          ))}
        </ol>
      </section>

      <section className="rounded-3xl border border-line bg-surface p-6 text-sm text-muted">
        <p className="flex items-center gap-2 font-semibold text-ink">
          <XIcon className="size-4 text-brand" aria-hidden /> What this prototype does not claim
        </p>
        <ul className="mt-2 list-inside list-disc space-y-1">
          <li>No proven queue-reduction percentages — those require a real pilot.</li>
          <li>Emails, QR security and sign-in are simulated in this browser only.</li>
          <li>No affiliation with any university or courier shown.</li>
        </ul>
      </section>
    </main>
  );
}
