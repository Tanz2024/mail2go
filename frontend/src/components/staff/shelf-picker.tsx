"use client";

import { useEffect, useRef, useState } from "react";
import { CaretDownIcon, CheckIcon, GridFourIcon, MapPinIcon } from "@phosphor-icons/react";
import type { ParcelSize } from "@/lib/types";
import { shortLocation, SIZE_LABEL } from "@/lib/domain/format";
import { AvailabilityText, ShelfSelector, useShelfOptions } from "./shelf-selector";
import { storageKind } from "@/lib/domain/shelf";
import { cn } from "@/lib/cn";
import { useT } from "@/components/staff/staff-language";

/**
 * Phone-first shelf choice: the best valid slot is shown large and selected,
 * alternatives are one tap away, and the full rack map is optional.
 *
 * If the chosen slot is taken by someone else meanwhile (live refresh), the
 * selection moves to the next best slot and says so. The server still
 * re-checks availability when the parcel is saved.
 */
export function ShelfPicker({
  centreId,
  parcelSize,
  value,
  onChange,
  studentId,
  parcelId,
  autoSelect = true,
}: {
  centreId: string;
  parcelSize: ParcelSize;
  value: string | null;
  onChange: (locationId: string | null) => void;
  studentId?: string | null;
  parcelId?: string;
  autoSelect?: boolean;
}) {
  const { locations, recs, availability, eligible } = useShelfOptions({ centreId, parcelSize, studentId, parcelId });
  // Keep the rack map visible so staff can see Rack A/B/C immediately.
  const [changing, setChanging] = useState(true);
  const { t } = useT();
  const [map, setMap] = useState(true);
  const [notice, setNotice] = useState<{ shelf: string | null; next: string | null } | null>(null);
  const userPicked = useRef(false);

  const selected = locations.find((l) => l.id === value) ?? null;
  const best = recs[0]?.location ?? null;
  // The chosen place filled up (or was disabled) meanwhile — e.g. another officer took the last space.
  const takenId = value && !eligible(value) ? value : null;

  useEffect(() => {
    // Selected slot became unavailable (another officer used it) → move to the next best.
    if (takenId) {
      const taken = locations.find((l) => l.id === takenId);
      // eslint-disable-next-line react-hooks/set-state-in-effect -- reacting to live data
      setNotice({ shelf: taken ? shortLocation(taken) : null, next: best ? shortLocation(best) : null });
      userPicked.current = false;
      onChange(best?.id ?? null);
      return;
    }
    // Follow the best suggestion until the officer picks something themselves.
    if (autoSelect && !userPicked.current && best && value !== best.id) onChange(best.id);
  }, [takenId, best, value, autoSelect, locations, onChange]);

  const pick = (id: string) => {
    userPicked.current = true;
    setNotice(null);
    onChange(id);
  };

  if (!recs.length) {
    return (
      <p role="alert" className="rounded-lg bg-danger-bg p-3 text-sm text-brand">
        {t("No storage with space fits a {size} parcel. Register it without a shelf and assign one later, or free a place.", { size: t(SIZE_LABEL[parcelSize]).toLowerCase() })}
      </p>
    );
  }

  const reasons = recs.find((r) => r.location.id === value)?.reasons;

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-3 rounded-xl border border-line bg-surface px-4 py-3" aria-live="polite">
        {selected ? (
          <>
            <div className="min-w-0 flex-1">
              <p className="text-[13px] text-muted">{selected.id === best?.id ? t("Suggested shelf") : t("Selected shelf")}</p>
              <p className="font-mono text-2xl font-semibold leading-tight tracking-tight" data-testid="selected-shelf">{shortLocation(selected)}</p>
              <p className="truncate text-[13px] text-muted" data-testid="selected-availability">
                {storageKind(selected) === "shared_shelf" ? t("Shared shelf") : t("Individual slot")} · <AvailabilityText loc={selected} availability={availability(selected)} />
              </p>
              {reasons && selected.id === best?.id && <p className="sr-only">{reasons.map((r) => t(r)).join(" · ")}</p>}
            </div>
            {best && selected.id !== best.id ? (
              <button type="button" onClick={() => pick(best.id)} className="min-h-11 shrink-0 rounded-full bg-brand-2/10 px-4 text-sm font-semibold text-brand-2">{t("Use suggestion")}</button>
            ) : (
              <MapPinIcon className="size-6 shrink-0 text-brand-2" weight="fill" aria-hidden />
            )}
          </>
        ) : (
          <p className="text-sm text-muted">{t("No shelf selected — you can assign one later.")}</p>
        )}
      </div>
      {notice && (
        <p role="status" className="text-sm text-brand">
          {notice.next
            ? t("{shelf} was just taken — suggested {next} instead.", { shelf: notice.shelf ?? t("That shelf"), next: notice.next })
            : t("{shelf} was just taken.", { shelf: notice.shelf ?? t("That shelf") })}
        </p>
      )}

      <button type="button" aria-expanded={changing} onClick={() => setChanging((v) => !v)} className="flex h-11 w-full items-center justify-between px-1 text-[15px] font-medium text-brand-2">
        {t("Change shelf")} <CaretDownIcon className={cn("size-4 transition-transform", changing && "rotate-180")} aria-hidden />
      </button>

      {changing && (
        <div className="space-y-2">
          <ul role="radiogroup" aria-label={t("Shelves")} className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface">
            {recs.map((r, i) => {
              const on = r.location.id === value;
              return (
                <li key={r.location.id} role="none">
                  <button type="button" role="radio" aria-checked={on} onClick={() => pick(r.location.id)} className="flex min-h-14 w-full items-center gap-3 px-4 py-2.5 text-left active:bg-bg">
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-2">
                        <span className="font-mono text-[16px] font-semibold">{shortLocation(r.location)}</span>
                        {i === 0 && <span className="rounded-full bg-brand-2/10 px-2 py-0.5 text-[11px] font-semibold text-brand-2">{t("Best")}</span>}
                      </span>
                      <span className="block truncate text-[13px] text-muted">
                        {storageKind(r.location) === "shared_shelf" ? t("Shared shelf") : t("Individual slot")} · <AvailabilityText loc={r.location} availability={availability(r.location)} />
                      </span>
                    </span>
                    <span aria-hidden className={cn("grid size-6 shrink-0 place-items-center rounded-full border-2", on ? "border-brand-2 bg-brand-2 text-white" : "border-line")}>
                      {on && <CheckIcon className="size-3.5" weight="bold" />}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
          <button type="button" aria-expanded={map} onClick={() => setMap((v) => !v)} className="flex h-11 items-center gap-2 px-1 text-sm font-medium text-muted">
            <GridFourIcon className="size-4" aria-hidden /> {map ? t("Hide shelf map") : t("Show shelf map")}
          </button>
          {map && <ShelfSelector centreId={centreId} parcelSize={parcelSize} value={value} onChange={pick} studentId={studentId} parcelId={parcelId} hideSuggestions />}
          {value && (
            <button type="button" onClick={() => { userPicked.current = true; onChange(null); }} className="h-11 px-1 text-sm text-muted underline-offset-2 hover:underline">
              {t("Assign shelf later")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
