"use client";

import { useMemo, useState } from "react";
import type { ParcelSize, StorageLocation } from "@/lib/types";
import { availabilityOf, fits, occupancyByLocation, recommendShelves, storageKind, type StorageAvailability } from "@/lib/domain/shelf";
import { shortLocation, SIZE_LABEL } from "@/lib/domain/format";
import { useData } from "@/lib/demo/hooks";
import { cn } from "@/lib/cn";
import { useT } from "@/components/staff/staff-language";

interface Props {
  centreId: string;
  parcelSize: ParcelSize;
  value: string | null;
  onChange: (locationId: string) => void;
  /** Used for the "same rack as student's other parcels" rule. */
  studentId?: string | null;
  /** The parcel being placed (its current slot counts as available). */
  parcelId?: string;
  /** Hide the suggestion list when the caller already shows it (the shelf picker). */
  hideSuggestions?: boolean;
}

/**
 * Storage in a centre with live availability (the parcel's own place counts as
 * free) and the rule-based ranking. Occupancy comes from the parcels themselves.
 */
export function useShelfOptions({ centreId, parcelSize, studentId, parcelId }: Pick<Props, "centreId" | "parcelSize" | "studentId" | "parcelId">) {
  const data = useData();
  const currentLocationId = parcelId ? (data.parcels.find((p) => p.id === parcelId)?.storageLocationId ?? null) : null;
  // Other parcels only: the parcel being placed never counts against itself.
  const occupancy = useMemo(() => occupancyByLocation(data.parcels.filter((p) => p.id !== parcelId)), [data.parcels, parcelId]);
  const locations = useMemo(
    () =>
      data.locations
        .filter((l) => l.collectionCentreId === centreId)
        .map((l) => (parcelId && l.parcelId === parcelId ? { ...l, parcelId: null } : l)),
    [data.locations, centreId, parcelId],
  );
  const recs = useMemo(
    () =>
      recommendShelves({
        centreId,
        parcelSize,
        locations,
        occupancy,
        studentLocationIds: studentId
          ? data.parcels
              .filter((p) => p.studentId === studentId && p.id !== parcelId && p.storageLocationId && p.status !== "collected")
              .map((p) => p.storageLocationId!)
          : [],
      }),
    [centreId, parcelSize, locations, studentId, data.parcels, parcelId, occupancy],
  );
  const availability = (l: StorageLocation): StorageAvailability => availabilityOf(l, occupancy);
  /** Can this parcel be put here now (space, enabled, fits)? Its current place always qualifies. */
  const eligible = (id: string | null) => {
    const l = locations.find((x) => x.id === id);
    if (!l) return false;
    if (l.id === currentLocationId) return true;
    return availability(l).acceptsNew && fits(l, parcelSize);
  };
  return { locations, recs, availability, eligible };
}

/** "Available" for a slot; "3 of 5 used · 2 remaining" for a shared shelf. */
export function AvailabilityText({ loc, availability }: { loc: StorageLocation; availability: StorageAvailability }) {
  const { t } = useT();
  if (loc.disabled) return <>{t("Not taking new parcels")}</>;
  if (storageKind(loc) === "individual_slot") return <>{availability.full ? t("Occupied") : t("Available")}</>;
  return (
    <>
      {t("{used} of {capacity} used", { used: availability.used, capacity: availability.capacity })} · {availability.full ? t("Full") : t("{remaining} remaining", { remaining: availability.remaining })}
    </>
  );
}

export function ShelfSelector({ centreId, parcelSize, value, onChange, studentId, parcelId, hideSuggestions }: Props) {
  const { locations, recs, availability } = useShelfOptions({ centreId, parcelSize, studentId, parcelId });
  const { t, location } = useT();
  const racks = useMemo(() => [...new Set(locations.map((l) => l.rack))], [locations]);
  const selected = locations.find((l) => l.id === value);
  const [rack, setRack] = useState<string>(selected?.rack ?? recs[0]?.location.rack ?? racks[0]);
  const shownRack = racks.includes(rack) ? rack : racks[0];
  const topId = recs[0]?.location.id;

  const inRack = locations.filter((l) => l.rack === shownRack);
  const levels = [...new Set(inRack.map((l) => l.level))].sort((a, b) => b - a);
  const free = locations.filter((l) => !l.disabled).reduce((n, l) => n + availability(l).remaining, 0);

  return (
    <div className="space-y-4">
      {hideSuggestions ? null : recs.length > 0 ? (
        <div>
          <p className="mb-2 px-1 text-[13px] text-muted">{t("Suggested for this size")}</p>
          <ul role="radiogroup" aria-label={t("Recommended collection location")} className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface">
            {recs.map((r, i) => {
              const isSel = r.location.id === value;
              return (
                <li key={r.location.id}>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={isSel}
                    onClick={() => {
                      onChange(r.location.id);
                      setRack(r.location.rack);
                    }}
                    className="flex min-h-14 w-full items-center gap-3 px-4 py-2.5 text-left active:bg-bg"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-2">
                        <span className="font-mono text-[16px] font-semibold">{shortLocation(r.location)}</span>
                        {i === 0 && <span className="rounded-full bg-brand-2/10 px-2 py-0.5 text-[11px] font-semibold text-brand-2">{t("Best")}</span>}
                      </span>
                      <span className="block truncate text-[13px] text-muted">{location(r.location)} · <AvailabilityText loc={r.location} availability={availability(r.location)} /></span>
                    </span>
                    <span aria-hidden className={cn("size-6 shrink-0 rounded-full border-2", isSel ? "border-[7px] border-brand-2" : "border-line")} />
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ) : (
        <p role="alert" className="rounded-lg bg-danger-bg p-3 text-sm text-brand">
          {t("No storage with space fits a {size} parcel in this centre. Free a place or place the parcel on hold.", { size: t(SIZE_LABEL[parcelSize]).toLowerCase() })}
        </p>
      )}

      <div>
        <div className="mb-2 flex items-center justify-between gap-2">
          <div role="tablist" aria-label={t("Racks")} className="inline-flex gap-0.5 rounded-lg bg-bg p-0.5">
            {racks.map((r) => (
              <button
                key={r}
                type="button"
                role="tab"
                aria-selected={r === shownRack}
                onClick={() => setRack(r)}
                className={cn(
                  "h-9 rounded-md px-3.5 text-sm font-semibold",
                  r === shownRack ? "bg-surface text-ink shadow-sm" : "text-muted hover:text-ink",
                )}
              >
                {t("Rack")} {r}
              </button>
            ))}
          </div>
          <span className="text-xs text-muted">{t("{n} places free", { n: free })}</span>
        </div>

        <div className="overflow-x-auto rounded-xl border border-line bg-bg p-3">
          <div className="min-w-fit space-y-1.5">
            {levels.map((level) => {
              const row = inRack.filter((l) => l.level === level).sort((a, b) => a.slot - b.slot);
              return (
                <div key={level} className="flex items-center gap-1.5">
                  <span className="w-12 shrink-0 text-[11px] font-medium text-muted">
                    L{String(level).padStart(2, "0")} <span className="text-muted">{row[0]?.size}</span>
                  </span>
                  {row.map((l) => (
                    <SlotCell key={l.id} loc={l} availability={availability(l)} size={parcelSize} selected={l.id === value} recommended={l.id === topId} onPick={onChange} />
                  ))}
                </div>
              );
            })}
          </div>
        </div>
        <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
          <li className="flex items-center gap-1.5"><span className="size-3 rounded border border-line bg-surface" /> {t("Free")}</li>
          <li className="flex items-center gap-1.5"><span className="size-3 rounded bg-ink/25" /> {t("Occupied")}</li>
          <li className="flex items-center gap-1.5"><span className="size-3 rounded border border-dashed border-line" /> {t("Too small")}</li>
          <li className="flex items-center gap-1.5"><span className="size-3 rounded ring-2 ring-accent" /> {t("Suggested")}</li>
          <li className="flex items-center gap-1.5"><span className="size-3 rounded bg-brand" /> {t("Selected")}</li>
        </ul>
      </div>
      <p className="text-sm" aria-live="polite">
        {selected ? (
          <>
            {t("Selected")}: <strong>{location(selected)}</strong>
            {selected.id !== topId && topId && <span className="text-muted"> ({t("manual override")})</span>}
          </>
        ) : (
          <span className="text-muted">{t("Pick a suggestion or tap any place with space to override.")}</span>
        )}
      </p>
    </div>
  );
}

function SlotCell({
  loc,
  availability,
  size,
  selected,
  recommended,
  onPick,
}: {
  loc: StorageLocation;
  availability: StorageAvailability;
  size: ParcelSize;
  selected: boolean;
  recommended: boolean;
  onPick: (id: string) => void;
}) {
  const shared = storageKind(loc) === "shared_shelf";
  const occupied = !availability.acceptsNew && !selected;
  const tooSmall = !fits(loc, size);
  const disabled = occupied || tooSmall;
  const { t, location } = useT();
  const state = shared
    ? t("{used} of {capacity} used", { used: availability.used, capacity: availability.capacity })
    : t(loc.disabled ? "not taking new parcels" : occupied ? "occupied" : tooSmall ? "too small" : "free");
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={() => onPick(loc.id)}
      aria-pressed={selected}
      aria-label={`${location(loc)}, ${state}${recommended ? `, ${t("suggested")}` : ""}`}
      title={`${shortLocation(loc)} · ${state}`}
      className={cn(
        "grid shrink-0 place-items-center rounded-md text-[10px] font-semibold transition",
        shared ? "h-8 min-w-16 px-2 sm:h-9" : "h-8 w-8 sm:h-9 sm:w-9",
        selected
          ? "bg-brand text-white"
          : occupied
            ? "bg-ink/25 text-white/80"
            : tooSmall
              ? "border border-dashed border-line text-muted/50"
              : "border border-line bg-surface text-muted hover:border-brand hover:text-brand",
        recommended && !selected && "ring-2 ring-accent ring-offset-1",
      )}
    >
      {shared ? `${availability.used}/${availability.capacity}` : String(loc.slot).padStart(2, "0")}
    </button>
  );
}
