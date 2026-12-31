"use client";

import { useState } from "react";
import { adminRequest } from "@/lib/services/api-client";
import { ActionError, AdminFrame, DataTable, Loading, useAdmin } from "@/components/admin/admin-ui";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/form";
import type { StorageKind } from "@/lib/types";

interface Row {
  id: string;
  collectionCentreId: string;
  kind: StorageKind;
  code: string;
  description: string;
  size: "S" | "M" | "L";
  capacity?: number;
  label?: string;
  disabled?: boolean;
  availability: { used: number; capacity: number; remaining: number; full: boolean };
  parcels: { id: string; trackingNumber: string; status: string }[];
}

const KIND_LABEL: Record<StorageKind, string> = { individual_slot: "Individual slot", shared_shelf: "Shared shelf" };
const SIZE_LABEL = { S: "Small", M: "Medium", L: "Large" } as const;

/** One row's editable settings (label for all; capacity for shared shelves; enable/disable). */
function RowEditor({ row, onDone }: { row: Row; onDone: (message: string | null, error: string | null) => void }) {
  const [label, setLabel] = useState(row.label ?? "");
  const [capacity, setCapacity] = useState(String(row.capacity ?? ""));
  const [busy, setBusy] = useState(false);
  const save = async (patch: Record<string, unknown>, ok: string) => {
    setBusy(true);
    const r = await adminRequest(`/storage/${encodeURIComponent(row.id)}`, { method: "POST", body: patch });
    setBusy(false);
    onDone(r.ok ? ok : null, r.ok ? null : r.error.message);
  };
  return (
    <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); void save({ label: label.trim() || null, ...(row.kind === "shared_shelf" ? { capacity: Number(capacity) } : {}) }, `${row.code} updated.`); }}>
      <div className="w-36"><Field label="Label" htmlFor={`label-${row.id}`}><Input id={`label-${row.id}`} value={label} maxLength={40} onChange={(e) => setLabel(e.target.value)} /></Field></div>
      {row.kind === "shared_shelf" && (
        <div className="w-28"><Field label="Capacity" htmlFor={`cap-${row.id}`}><Input id={`cap-${row.id}`} type="number" min={Math.max(1, row.availability.used)} max={200} value={capacity} onChange={(e) => setCapacity(e.target.value)} /></Field></div>
      )}
      <Button type="submit" variant="secondary" size="sm" disabled={busy}>Save</Button>
      <Button variant="ghost" size="sm" disabled={busy} onClick={() => void save({ disabled: !row.disabled }, row.disabled ? `${row.code} re-enabled.` : `${row.code} won't take new parcels.`)}>
        {row.disabled ? "Re-enable" : "Disable for new parcels"}
      </Button>
    </form>
  );
}

interface PageResult {
  items: Row[];
  total: number;
  page: number;
  pageCount: number;
  totals: { used: number; capacity: number };
  racks: { rack: string; locations: number; used: number; capacity: number; sharedShelves: number }[];
}

export default function StoragePage() {
  const [centreId, setCentreId] = useState("");
  const [filter, setFilter] = useState<"" | StorageKind>("");
  const [status, setStatus] = useState<"" | "available" | "full" | "disabled">("");
  const [rack, setRack] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<string | null>(null);
  const [form, setForm] = useState({ kind: "shared_shelf" as StorageKind, rack: "", level: "2", slot: "1", size: "L", capacity: "5", label: "" });
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const query = new URLSearchParams(Object.entries({ centreId, kind: filter, status, rack, search: search.trim(), page: String(page), pageSize: "25" }).filter(([, v]) => v)).toString();
  const view = useAdmin<PageResult>(`/storage?${query}`);
  const reset = () => setPage(1);

  async function create() {
    setError(null);
    setNotice(null);
    const body = { centreId, kind: form.kind, rack: form.rack, level: Number(form.level), size: form.size, ...(form.kind === "shared_shelf" ? { capacity: Number(form.capacity) } : { slot: Number(form.slot) }), ...(form.label.trim() ? { label: form.label.trim() } : {}) };
    const r = await adminRequest<{ location: { id: string } }>("/storage", { method: "POST", body });
    if (!r.ok) return setError(r.error.message);
    setNotice(`${KIND_LABEL[form.kind]} created.`);
    setForm({ ...form, rack: "", label: "" });
    view.reload();
  }

  return (
    <AdminFrame title="Storage" description="Individual slots hold one parcel each. Shared shelves hold several parcels up to the capacity you set. Each collection centre can use either or both." permission="admin.storage.manage">
      {(access) => {
        const centres = access.centres.filter((c) => access.permissions["admin.storage.manage"]?.includes(c.id));
        const result = view.data;
        return (
          <div className="space-y-5">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Field label="Collection centre" htmlFor="st-centre">
                <Select id="st-centre" value={centreId} onChange={(e) => { setCentreId(e.target.value); setRack(""); reset(); }}>
                  <option value="">All my centres</option>
                  {centres.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </Select>
              </Field>
              <Field label="Storage type" htmlFor="st-kind">
                <Select id="st-kind" value={filter} onChange={(e) => { setFilter(e.target.value as typeof filter); reset(); }}>
                  <option value="">Individual slots and shared shelves</option>
                  <option value="individual_slot">Individual slots</option>
                  <option value="shared_shelf">Shared shelves</option>
                </Select>
              </Field>
              <Field label="Status" htmlFor="st-status">
                <Select id="st-status" value={status} onChange={(e) => { setStatus(e.target.value as typeof status); reset(); }}>
                  <option value="">Any status</option>
                  <option value="available">Has space</option>
                  <option value="full">Full</option>
                  <option value="disabled">Not taking new parcels</option>
                </Select>
              </Field>
              <Field label="Search" htmlFor="st-search" hint="Location code, label or tracking number">
                <Input id="st-search" type="search" value={search} maxLength={60} onChange={(e) => { setSearch(e.target.value); reset(); }} />
              </Field>
            </div>

            {result && result.racks.length > 0 && (
              <nav aria-label="Racks" className="-mx-4 overflow-x-auto px-4">
                <ul className="flex gap-1.5 whitespace-nowrap">
                  <li><button type="button" aria-pressed={rack === ""} onClick={() => { setRack(""); reset(); }} className={`min-h-11 rounded-full border px-3.5 text-sm font-medium ${rack === "" ? "border-brand-2 bg-brand-2/[0.08] text-brand-2" : "border-line text-muted"}`}>All racks</button></li>
                  {result.racks.map((r) => (
                    <li key={r.rack}>
                      <button type="button" aria-pressed={rack === r.rack} onClick={() => { setRack(r.rack); reset(); }} className={`min-h-11 rounded-full border px-3.5 text-sm font-medium ${rack === r.rack ? "border-brand-2 bg-brand-2/[0.08] text-brand-2" : "border-line text-muted"}`}>
                        Rack {r.rack} <span className="tabular-nums">· {r.used}/{r.capacity}</span>{r.sharedShelves ? ` · ${r.sharedShelves} shared` : ""}
                      </button>
                    </li>
                  ))}
                </ul>
              </nav>
            )}

            <section aria-labelledby="st-new" className="rounded-xl bg-surface p-4">
              <h2 id="st-new" className="text-lg font-semibold">Add storage</h2>
              {!centreId ? (
                <p className="mt-1 text-sm text-muted">Choose a collection centre above to add storage to it.</p>
              ) : (
                <form className="mt-3 grid gap-3 sm:grid-cols-3 lg:grid-cols-6 lg:items-end" onSubmit={(e) => { e.preventDefault(); void create(); }}>
                  <Field label="Type" htmlFor="st-new-kind">
                    <Select id="st-new-kind" value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value as StorageKind })}>
                      <option value="shared_shelf">Shared shelf</option>
                      <option value="individual_slot">Individual slot</option>
                    </Select>
                  </Field>
                  <Field label="Rack" htmlFor="st-new-rack"><Input id="st-new-rack" value={form.rack} maxLength={4} required onChange={(e) => setForm({ ...form, rack: e.target.value })} /></Field>
                  <Field label="Level" htmlFor="st-new-level"><Input id="st-new-level" type="number" min={1} max={20} required value={form.level} onChange={(e) => setForm({ ...form, level: e.target.value })} /></Field>
                  {form.kind === "individual_slot" ? (
                    <Field label="Slot number" htmlFor="st-new-slot"><Input id="st-new-slot" type="number" min={1} max={99} required value={form.slot} onChange={(e) => setForm({ ...form, slot: e.target.value })} /></Field>
                  ) : (
                    <Field label="Capacity (parcels)" htmlFor="st-new-cap" hint="A parcel count, not a size guarantee."><Input id="st-new-cap" type="number" min={1} max={200} required value={form.capacity} onChange={(e) => setForm({ ...form, capacity: e.target.value })} /></Field>
                  )}
                  <Field label="Largest parcel size" htmlFor="st-new-size">
                    <Select id="st-new-size" value={form.size} onChange={(e) => setForm({ ...form, size: e.target.value })}>
                      <option value="S">Small</option><option value="M">Medium</option><option value="L">Large</option>
                    </Select>
                  </Field>
                  <Button type="submit">Add {form.kind === "shared_shelf" ? "shared shelf" : "slot"}</Button>
                </form>
              )}
            </section>

            <ActionError message={error} />
            {notice && <Alert tone="success" live>{notice}</Alert>}
            {view.loading && !result ? <Loading /> : view.error ? <Alert tone="danger" live>{view.error}</Alert> : result && (
              <div aria-busy={view.loading}>
                <DataTable
                  caption={`${result.total} locations${rack ? ` in rack ${rack}` : ""} · ${result.totals.used} of ${result.totals.capacity} places in use`}
                  columns={["Location", "Type", "Size", "In use", "Status", "Parcels", ""]}
                  rows={result.items.map((r) => [
                    <span key="c"><span className="font-mono font-semibold">{r.code}</span><br /><span className="text-xs text-muted">{r.description}</span></span>,
                    KIND_LABEL[r.kind],
                    SIZE_LABEL[r.size],
                    <span key="u" className="tabular-nums">{r.availability.used} of {r.availability.capacity}{r.kind === "shared_shelf" ? ` · ${r.availability.remaining} remaining` : ""}</span>,
                    r.disabled ? "Not taking new parcels" : r.availability.full ? "Full" : "Available",
                    r.parcels.length ? <span key="p" className="font-mono text-xs">{r.parcels.slice(0, 5).map((p) => p.trackingNumber).join(", ")}{r.parcels.length > 5 ? ` +${r.parcels.length - 5} more` : ""}</span> : "—",
                    editing === r.id
                      ? <RowEditor key="e" row={r} onDone={(ok, err) => { setNotice(ok); setError(err); if (ok) { setEditing(null); view.reload(); } }} />
                      : <Button key="e" size="sm" variant="ghost" onClick={() => setEditing(r.id)} aria-label={`Edit ${r.code}`}>Edit</Button>,
                  ])}
                  empty="No storage matches these filters."
                />
                {result.pageCount > 1 && (
                  <nav aria-label="Storage pages" className="mt-3 flex items-center justify-between text-sm">
                    <Button variant="secondary" disabled={result.page <= 1} onClick={() => setPage(result.page - 1)}>Previous</Button>
                    <span aria-live="polite">Page {result.page} of {result.pageCount}</span>
                    <Button variant="secondary" disabled={result.page >= result.pageCount} onClick={() => setPage(result.page + 1)}>Next</Button>
                  </nav>
                )}
              </div>
            )}
          </div>
        );
      }}
    </AdminFrame>
  );
}
