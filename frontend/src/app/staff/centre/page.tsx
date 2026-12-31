"use client";

import { defaultMalay } from "@/lib/locale";
import { MapPinIcon } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { AuthCard } from "@/components/auth/auth-card";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { completeSso } from "@/lib/services/api-client";
import { chooseStaffCentre, listStaffCentres, type StaffCentre } from "@/lib/services/identity-client";

/**
 * Staff choose the collection centre they're working at — explicitly, every time it changes.
 * Every parcel action is then recorded with this staff member and this centre.
 */
export default function StaffCentrePage() {
  const router = useRouter();
  const [ms, setMs] = useState(defaultMalay);
  const [centres, setCentres] = useState<StaffCentre[] | null>(null);
  const [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let saved = defaultMalay();
    try {
      const locale = window.localStorage.getItem("unimail-locale");
      if (locale) saved = locale !== "en";
    } catch { /* storage unavailable */ }
    // eslint-disable-next-line react-hooks/set-state-in-effect -- saved language is known only after hydration
    setMs(saved);
    void listStaffCentres().then((r) => {
      if (!r.ok) { if (r.error.code === "UNAUTHORIZED") router.replace("/login?next=/staff"); return setError(r.error.message); }
      setCentres(r.value.centres);
      setSelected(r.value.currentCentreId ?? (r.value.centres.length === 1 ? r.value.centres[0].id : ""));
    });
  }, [router]);

  async function save() {
    setBusy(true); setError(null);
    const r = await chooseStaffCentre(selected);
    if (!r.ok) { setBusy(false); return setError(r.error.message); }
    await completeSso();
    router.replace("/staff");
  }

  return (
    <AuthCard title={ms ? "Pilih pusat kutipan" : "Choose your collection centre"} description={ms ? "Pilih pusat tempat anda bertugas hari ini. Setiap tindakan bungkusan direkodkan dengan nama anda dan pusat ini." : "Choose the centre you're working at today. Every parcel action is recorded with your name and this centre."}>
      {error && <Alert tone="danger" live className="mb-5">{error}</Alert>}
      {!centres && !error && <p className="text-sm text-muted" aria-busy="true">{ms ? "Memuatkan…" : "Loading…"}</p>}
      {centres && <fieldset className="space-y-3">
        <legend className="sr-only">{ms ? "Pusat kutipan" : "Collection centre"}</legend>
        {centres.map((c) => (
          <label key={c.id} className="flex min-h-14 cursor-pointer items-center gap-3 rounded-xl border border-line bg-surface px-4 py-3 has-[:checked]:border-brand has-[:checked]:bg-info-bg">
            <input type="radio" name="centre" value={c.id} checked={selected === c.id} onChange={() => setSelected(c.id)} className="size-4 accent-brand" />
            <MapPinIcon className="size-5 shrink-0 text-brand" aria-hidden />
            <span className="min-w-0"><span className="block font-semibold text-ink">{c.name}</span><span className="block text-sm text-muted">{c.campusName}</span></span>
          </label>
        ))}
      </fieldset>}
      {centres && <Button type="button" className="mt-6 h-12 w-full rounded-xl bg-brand hover:bg-brand-2 active:bg-brand-active" disabled={busy || !selected} onClick={() => void save()}>{busy ? (ms ? "Menyimpan…" : "Saving…") : (ms ? "Teruskan" : "Continue")}</Button>}
    </AuthCard>
  );
}
