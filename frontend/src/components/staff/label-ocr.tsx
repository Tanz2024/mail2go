"use client";

import { terms } from "@/lib/organization";
import { useRef, useState } from "react";
import { CameraIcon, XCircleIcon } from "@phosphor-icons/react";
import { parseParcelLabel, type LabelFields } from "@/lib/staff/label-reader";
import { useT } from "@/components/staff/staff-language";

/** Served by this site (scripts/copy-ocr-assets.mjs); label photos and text never leave the device. */
const OCR_PATHS = { workerPath: "/ocr/worker.min.js", corePath: "/ocr", langPath: "/ocr", workerBlobURL: false };

type Props = { onRead: (fields: LabelFields) => void };

export function LabelOcr({ onRead }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<LabelFields | null>(null);
  const { t } = useT();

  const read = async (file: File) => {
    setBusy(true); setError(null); setProgress(0);
    let engineReady = false;
    try {
      const bitmap = await createImageBitmap(file);
      const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
      // Remove a small border and improve contrast locally before OCR. The
      // original photo is never retained or uploaded.
      const crop = 0.04;
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale * (1 - crop * 2)));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale * (1 - crop * 2)));
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas unavailable");
      ctx.filter = "grayscale(1) contrast(1.18) brightness(1.04)";
      ctx.drawImage(bitmap, bitmap.width * crop, bitmap.height * crop, bitmap.width * (1 - crop * 2), bitmap.height * (1 - crop * 2), 0, 0, canvas.width, canvas.height);
      bitmap.close();
      const { createWorker } = await import("tesseract.js");
      const worker = await createWorker("eng", 1, { ...OCR_PATHS, logger: (m: { progress?: number }) => setProgress(Math.round((m.progress ?? 0) * 100)) });
      engineReady = true;
      try {
        let result = await worker.recognize(canvas);
        // A sideways phone capture is common in a parcel queue. Retry once
        // with a quarter-turn only when the first pass is weak.
        if ((result.data.confidence ?? 0) < 45) {
          const rotated = document.createElement("canvas");
          rotated.width = canvas.height; rotated.height = canvas.width;
          const rotatedCtx = rotated.getContext("2d");
          if (rotatedCtx) {
            rotatedCtx.translate(rotated.width, 0); rotatedCtx.rotate(Math.PI / 2);
            rotatedCtx.drawImage(canvas, 0, 0);
            const retry = await worker.recognize(rotated);
            if ((retry.data.confidence ?? 0) > (result.data.confidence ?? 0)) result = retry;
          }
          rotated.width = 1; rotated.height = 1;
        }
        const fields = { ...parseParcelLabel(result.data.text), ocrConfidence: Math.round(result.data.confidence ?? 0) };
        if (!Object.keys(fields).length) throw new Error("No label details found");
        setFields(fields);
        onRead(fields);
      } finally {
        await worker.terminate();
        canvas.width = 1; canvas.height = 1;
      }
    } catch {
      setError(engineReady ? t("The label could not be read. Retake the photo or enter the details manually.") : t("The label reader could not be loaded. Enter the details manually, or reload the page and try again."));
    } finally { setBusy(false); }
  };

  return <div className="space-y-2">
    <input ref={input} type="file" accept="image/*" capture="environment" className="sr-only" aria-hidden="true" tabIndex={-1} onChange={(e) => { const file = e.target.files?.[0]; if (file) void read(file); e.currentTarget.value = ""; }} />
    <button type="button" disabled={busy} onClick={() => input.current?.click()} className="flex h-11 w-full items-center justify-center gap-2 rounded-xl border border-brand-2 px-3 text-[15px] font-semibold text-brand-2 disabled:opacity-50"><CameraIcon className="size-5" aria-hidden />{busy ? t("Reading label… {n}%", { n: progress }) : t("Read label")}</button>
    {fields && <div role="status" className="rounded-lg border border-line bg-surface p-3 text-sm"><p className="font-semibold text-ink">{t("Label details found")}</p><dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-muted">{([['Recipient', fields.name], [terms('Student ID'), fields.studentId], ['Email', fields.email], ['Tracking', fields.tracking], ['Reference', fields.reference], ['Courier', fields.courier], ['Marketplace', fields.marketplace], ['Order', fields.orderNumber]] as const).filter(([, value]) => value).map(([label, value]) => <div key={label} className="contents"><dt>{t(label)}</dt><dd className="min-w-0 truncate text-ink">{value}</dd></div>)}</dl><p className="mt-2 text-xs text-muted">{fields.ocrConfidence !== undefined && fields.ocrConfidence < 60 ? t("Low-confidence read. Check the label and correct any field before registering.") : t("Review the fields before registering. OCR is not ownership proof.")}</p></div>}
    {error && <p role="alert" className="flex items-start gap-2 rounded-lg bg-warning-bg p-3 text-sm text-ink"><XCircleIcon className="mt-0.5 size-5 shrink-0 text-brand" aria-hidden />{error}</p>}
  </div>;
}
