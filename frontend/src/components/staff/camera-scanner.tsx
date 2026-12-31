"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { BrowserCodeReader, BrowserMultiFormatReader, BrowserQRCodeReader, type IScannerControls } from "@zxing/browser";
import { BarcodeFormat, DecodeHintType } from "@zxing/library";
import { CameraIcon, CameraRotateIcon, FlashlightIcon, XIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { buzz } from "@/lib/staff/device";
import { cn } from "@/lib/cn";
import { tk } from "@/lib/staff/i18n";
import { useT } from "@/components/staff/staff-language";

/**
 * Camera scanner built on ZXing (pure JavaScript), so it works in iPhone
 * Safari and Android Chrome without the experimental BarcodeDetector API.
 *
 * - "barcode" reads courier labels (Code 128/39, EAN/UPC, ITF, QR, Data Matrix…)
 * - "qr" reads only QR codes (student pickup codes), which avoids misreads
 *
 * One scan = one result: the camera stops after the first successful read and
 * is always released when the component unmounts. Manual entry stays the
 * fallback in every failure state.
 */

type State =
  | { kind: "off" }
  | { kind: "starting" }
  | { kind: "scanning" }
  | { kind: "problem"; title: string; help: string };

const START_TIMEOUT_MS = 10_000;
/** After this long without a read, suggest the torch or typing the code (glare, poor light, damaged labels). */
const HINT_AFTER_MS = 8_000;

const isIos = () => typeof navigator !== "undefined" && /iP(hone|ad|od)/.test(navigator.userAgent);

function explain(error: unknown): { title: string; help: string } {
  const name = error instanceof DOMException || error instanceof Error ? error.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return {
      title: tk("Camera access is blocked"),
      help: isIos()
        ? tk("Open Settings › Safari › Camera and choose Allow (or tap “aA” in the address bar › Website Settings › Camera). Then try again, or type the code below.")
        : tk("Tap the lock icon next to the address, allow Camera for this site, then try again — or type the code below."),
    };
  }
  if (name === "NotFoundError" || name === "OverconstrainedError") return { title: tk("No camera found"), help: tk("This device has no usable camera. Type the code below instead.") };
  if (name === "NotReadableError" || name === "AbortError") return { title: tk("Camera is busy"), help: tk("Another app may be using the camera. Close it and try again, or type the code below.") };
  return { title: tk("The camera couldn't start"), help: tk("Try again, or type the code below.") };
}

export function CameraScanner({
  onScan,
  onManualEntry,
  kind = "barcode",
  autoStart = false,
  startOnMount = false,
  startLabel,
}: {
  onScan: (value: string) => void;
  onManualEntry?: () => void;
  kind?: "barcode" | "qr";
  /** Start immediately if camera permission was already granted (no surprise prompt). */
  autoStart?: boolean;
  /** Start right away (use after an explicit "scan next" tap). */
  startOnMount?: boolean;
  startLabel?: string;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const controls = useRef<IScannerControls | null>(null);
  const handled = useRef(false);
  // Each start gets a number; results and handles from an older start are discarded,
  // so overlapping starts (e.g. React StrictMode in development) can't race.
  const attempt = useRef(0);
  const onScanRef = useRef(onScan);
  const [state, setState] = useState<State>({ kind: "off" });
  const { t } = useT();
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [deviceId, setDeviceId] = useState<string | undefined>();
  const [torch, setTorch] = useState(false);
  const [torchSupported, setTorchSupported] = useState(false);
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    onScanRef.current = onScan;
  }, [onScan]);

  const stop = useCallback(() => {
    // Also cancels a start still in progress (e.g. leaving the page while the camera opens).
    attempt.current++;
    controls.current?.stop();
    controls.current = null;
  }, []);

  const start = useCallback(
    async (preferredDevice?: string) => {
      stop();
      handled.current = false;
      const mine = ++attempt.current;
      if (typeof window !== "undefined" && !window.isSecureContext) {
        return setState({ kind: "problem", title: tk("Camera needs a secure connection"), help: tk("Open Mail2Go over https:// to scan. You can type the code below meanwhile.") });
      }
      if (!navigator.mediaDevices?.getUserMedia) {
        return setState({ kind: "problem", title: tk("Scanning isn't supported here"), help: tk("This browser can't use the camera. Type the code below, or open Mail2Go in Safari or Chrome.") });
      }
      setState({ kind: "starting" });
      setTorch(false);
      setSlow(false);
      try {
        // The live preview is portalled only after the state update. Wait until the
        // video element exists before ZXing attaches its stream; a busy phone can
        // need more than one frame to draw it.
        for (let frame = 0; frame < 120 && (frame === 0 || !videoRef.current); frame++) await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
        if (mine !== attempt.current) return;
        const videoElement = videoRef.current;
        if (!videoElement) throw new Error("Scanner preview is not ready");
        const hints = new Map<DecodeHintType, unknown>([[DecodeHintType.TRY_HARDER, true]]);
        if (kind === "barcode") hints.set(DecodeHintType.POSSIBLE_FORMATS, [
          BarcodeFormat.CODE_128, BarcodeFormat.CODE_39, BarcodeFormat.CODE_93,
          BarcodeFormat.EAN_13, BarcodeFormat.EAN_8, BarcodeFormat.ITF,
          BarcodeFormat.QR_CODE, BarcodeFormat.DATA_MATRIX,
        ]);
        const reader = kind === "qr"
          ? new BrowserQRCodeReader(hints, { delayBetweenScanAttempts: 250 })
          : new BrowserMultiFormatReader(hints, { delayBetweenScanAttempts: 250 });
        const video: MediaTrackConstraints = preferredDevice
          ? { deviceId: { exact: preferredDevice }, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } }
          : { facingMode: { exact: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } };
        const onResult = (result: { getText(): string } | undefined) => {
          if (!result || handled.current || mine !== attempt.current) return;
          handled.current = true;
          buzz();
          stop();
          // The scan has completed, so the scanner history entry must not sit
          // behind the verification/registration result screen.
          if (window.location.hash === "#scanner") window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
          setState({ kind: "off" });
          onScanRef.current(result.getText());
        };
        let started: IScannerControls;
        try {
          started = await reader.decodeFromConstraints({ video, audio: false }, videoElement, onResult);
        } catch (first) {
          // Laptops and some tablets have no rear camera: fall back to whichever camera exists.
          if (preferredDevice || (first as Error)?.name !== "OverconstrainedError" || mine !== attempt.current) throw first;
          started = await reader.decodeFromConstraints({ video: { ...video, facingMode: { ideal: "environment" } }, audio: false }, videoElement, onResult);
        }
        if (mine !== attempt.current) {
          started.stop(); // superseded by a newer start
          return;
        }
        controls.current = started;
        // Safari can attach the MediaStream without starting playback when the
        // element was mounted during a state transition.
        await videoElement.play().catch(() => undefined);
        // ZXing can decode a frame before this call returns: honour that result and release the camera.
        if (handled.current) {
          stop();
          return;
        }
        setState({ kind: "scanning" });
        // Labels are only available after permission; offer switching when there's more than one camera.
        const stream = videoRef.current?.srcObject as MediaStream | null;
        const track = stream?.getVideoTracks()[0];
        const settings = track?.getSettings();
        setDeviceId(settings?.deviceId);
        setTorchSupported(!!track && typeof track.getCapabilities === "function" && "torch" in track.getCapabilities());
        BrowserCodeReader.listVideoInputDevices().then((all) => {
          const rear = all.filter((d) => /back|rear|environment|world-facing/i.test(d.label));
          setDevices(rear.length ? rear : all);
        }, () => setDevices([]));
      } catch (e) {
        if (mine !== attempt.current) return;
        stop();
        BrowserCodeReader.listVideoInputDevices().then((all) => {
          const rear = all.filter((d) => /back|rear|environment|world-facing/i.test(d.label));
          setDevices(rear.length ? rear : all);
        }, () => setDevices([]));
        setState({ kind: "problem", ...explain(e) });
      }
    },
    [kind, stop],
  );

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- starting the camera is an external effect
    if (startOnMount) void start();
    // Only on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const live = state.kind === "scanning" || state.kind === "starting";

  // Treat the scanner as an in-app screen. The history entry lets the iPhone
  // back gesture close it without opening a new Safari tab or losing the page.
  useEffect(() => {
    if (!live) return;
    const onPopState = () => {
      stop();
      setState({ kind: "off" });
    };
    window.addEventListener("popstate", onPopState);
    if (window.location.hash !== "#scanner") window.history.pushState({ scanner: true }, "", "#scanner");
    return () => window.removeEventListener("popstate", onPopState);
  }, [live, stop]);

  useEffect(() => {
    if (!autoStart || startOnMount) return;
    let cancelled = false;
    // Only auto-start when permission is already granted, so no prompt appears unexpectedly.
    navigator.permissions
      ?.query({ name: "camera" as PermissionName })
      .then((p) => {
        if (!cancelled && p.state === "granted") void start();
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [autoStart, startOnMount, start]);

  // Never sit on "Starting camera…": a hidden permission prompt or a camera that
  // never delivers frames ends in a clear message with retry and manual entry.
  useEffect(() => {
    if (state.kind !== "starting") return;
    const timer = window.setTimeout(() => {
      stop();
      setState({ kind: "problem", title: tk("The camera is taking too long to start"), help: tk("Check for a camera permission prompt and allow it, then try again — or type the code below.") });
    }, START_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [state.kind, stop]);

  useEffect(() => {
    if (state.kind !== "scanning") return;
    const timer = window.setTimeout(() => setSlow(true), HINT_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [state.kind]);

  // Always release the camera when leaving the screen.
  useEffect(() => stop, [stop]);

  const switchCamera = () => {
    if (devices.length < 2) return;
    const i = devices.findIndex((d) => d.deviceId === deviceId);
    void start(devices[(i + 1) % devices.length].deviceId);
  };

  const toggleTorch = async () => {
    const track = (videoRef.current?.srcObject as MediaStream | null)?.getVideoTracks()[0];
    if (!track || !torchSupported) return;
    const next = !torch;
    try {
      await track.applyConstraints({ advanced: [{ torch: next } as MediaTrackConstraintSet] });
      setTorch(next);
    } catch {
      setTorch(false);
    }
  };

  useEffect(() => {
    if (!live) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = previous; };
  }, [live]);

  return (
    <div className="space-y-2.5">
      {live && typeof document !== "undefined" && createPortal(<div className="fixed inset-0 z-[100] h-screen min-h-[100dvh] w-screen overflow-hidden bg-[#111014] overscroll-none" data-scanner-shell="fullscreen">
        <video ref={videoRef} autoPlay muted playsInline className="absolute inset-0 size-full bg-black object-cover" aria-label={t("Camera preview")} />
        <div className="absolute inset-x-0 top-0 flex items-center justify-between bg-gradient-to-b from-black/80 via-black/35 to-transparent px-5 pb-14 pt-[calc(1rem+env(safe-area-inset-top))] text-white">
          <p className="text-sm font-semibold">{kind === "qr" ? t("Scan pickup QR") : t("Scan barcode")}</p>
          <button type="button" onClick={() => { stop(); if (window.location.hash === "#scanner") window.history.back(); else setState({ kind: "off" }); }} aria-label={t("Close scanner")} className="grid size-11 place-items-center rounded-full bg-black/50 ring-1 ring-white/15 active:scale-95"><XIcon className="size-5" aria-hidden /></button>
        </div>
        <div aria-hidden className={cn("absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2", kind === "qr" ? "aspect-square w-[min(68vw,280px)] shadow-[0_0_0_9999px_rgba(0,0,0,0.42)]" : "h-[32%] w-[76%] aspect-auto") }>
          <span className="absolute left-0 top-0 size-12 rounded-tl-[28px] border-l-[4px] border-t-[4px] border-[#0A66FF] drop-shadow-[0_0_5px_rgba(10,102,255,0.75)]" />
          <span className="absolute right-0 top-0 size-12 rounded-tr-[28px] border-r-[4px] border-t-[4px] border-[#0A66FF] drop-shadow-[0_0_5px_rgba(10,102,255,0.75)]" />
          <span className="absolute bottom-0 left-0 size-12 rounded-bl-[28px] border-b-[4px] border-l-[4px] border-[#0A66FF] drop-shadow-[0_0_5px_rgba(10,102,255,0.75)]" />
          <span className="absolute bottom-0 right-0 size-12 rounded-br-[28px] border-b-[4px] border-r-[4px] border-[#0A66FF] drop-shadow-[0_0_5px_rgba(10,102,255,0.75)]" />
          {kind === "qr" && <span className="absolute inset-x-5 top-1/2 h-px bg-[#0A66FF]/80 shadow-[0_0_8px_#0A66FF]" />}
        </div>
        <p className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 via-black/40 to-transparent px-6 pb-[calc(2.25rem+env(safe-area-inset-bottom))] pt-24 text-center text-[15px] font-medium leading-6 text-white" role="status">
          {state.kind === "starting" ? t("Starting camera… allow access if your phone asks") : slow ? (torchSupported ? t("Can't read it? Turn on the torch, move a little closer, or close this and type the code.") : t("Can't read it? Move a little closer and avoid glare, or close this and type the code.")) : kind === "qr" ? t("Point at the student's QR code") : t("Fit the barcode inside the frame")}
        </p>
        <button type="button" onClick={() => { stop(); onManualEntry?.(); if (window.location.hash === "#scanner") window.history.back(); else setState({ kind: "off" }); }} className="absolute bottom-[calc(4.75rem+env(safe-area-inset-bottom))] left-1/2 -translate-x-1/2 rounded-full border border-white/35 bg-black/45 px-4 py-2.5 text-sm font-semibold text-white backdrop-blur-sm">
          {t("Enter code manually")}
        </button>
        <div className="absolute right-4 top-[calc(4.5rem+env(safe-area-inset-top))] flex gap-2">
        {torchSupported && state.kind === "scanning" && (
          <button type="button" onClick={() => void toggleTorch()} aria-label={t("Toggle torch")} aria-pressed={torch} className={cn("grid size-11 place-items-center rounded-full text-white", torch ? "bg-[#0A66FF]" : "bg-black/45")}>
            <FlashlightIcon className="size-5" aria-hidden />
          </button>
        )}
        {devices.length > 1 && state.kind === "scanning" && (
          <button type="button" onClick={switchCamera} aria-label={t("Switch camera")} className="grid size-11 place-items-center rounded-full bg-black/45 text-white">
            <CameraRotateIcon className="size-5" aria-hidden />
          </button>
        )}
        </div>
      </div>, document.body)}

      {state.kind === "problem" && (
        <div role="alert" className="flex flex-wrap gap-2.5 rounded-xl border border-warning/25 bg-warning-bg p-3 text-sm">
          <WarningCircleIcon className="mt-0.5 size-5 shrink-0 text-brand" aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="font-semibold text-ink">{t(state.title)}</p>
            <p className="mt-0.5 text-ink/75">{t(state.help)}</p>
          </div>
          {devices.length > 0 && <div className="mt-3 flex w-full flex-wrap gap-2">
            {devices.map((device, index) => <button key={device.deviceId} type="button" onClick={() => void start(device.deviceId)} className="min-h-11 rounded-lg border border-line bg-surface px-3 text-[13px] font-semibold text-ink">
              {device.label || `${t("Camera")} ${index + 1}`}
            </button>)}
          </div>}
        </div>
      )}

      {!live && (
        <button type="button" onClick={() => void start()} className="flex h-12 w-full items-center justify-center gap-2 rounded-[16px] bg-brand-2 text-[15px] font-semibold text-white shadow-sm transition active:scale-[0.99] active:brightness-95">
          <CameraIcon className="size-5" aria-hidden /> {state.kind === "problem" ? t("Try camera again") : (startLabel ?? (kind === "qr" ? t("Scan pickup QR") : t("Scan barcode")))}
        </button>
      )}
    </div>
  );
}
