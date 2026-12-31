"use client";

import { useSyncExternalStore } from "react";

const subscribeOnline = (cb: () => void) => {
  window.addEventListener("online", cb);
  window.addEventListener("offline", cb);
  return () => {
    window.removeEventListener("online", cb);
    window.removeEventListener("offline", cb);
  };
};

/** Browser connectivity. Server-confirmed actions are blocked while this is false. */
export function useOnline() {
  return useSyncExternalStore(subscribeOnline, () => navigator.onLine, () => true);
}

const isTextField = () => {
  const el = document.activeElement as HTMLElement | null;
  if (!el) return false;
  if (el.tagName === "TEXTAREA" || el.tagName === "SELECT") return true;
  return el.tagName === "INPUT" && !["checkbox", "radio", "button", "submit", "file"].includes((el as HTMLInputElement).type);
};

// Debounced value read by every render. Reading document.activeElement during
// render would let any blur-triggered re-render undo the delay below.
let typing = false;

const subscribeFocus = (cb: () => void) => {
  let timer: number | undefined;
  // Bring the tab bar back only after the tap that closed the keyboard has
  // landed; otherwise the layout shifts between press and release and the tap
  // hits the wrong element.
  const onOut = () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      typing = isTextField();
      cb();
    }, 250);
  };
  const onIn = () => {
    // Entering a text field hides the bar at once; focusing anything else
    // (e.g. pressing a button) counts as leaving, which is delayed.
    if (!isTextField()) return onOut();
    window.clearTimeout(timer);
    typing = true;
    cb();
  };
  typing = isTextField();
  document.addEventListener("focusin", onIn);
  document.addEventListener("focusout", onOut);
  return () => {
    window.clearTimeout(timer);
    document.removeEventListener("focusin", onIn);
    document.removeEventListener("focusout", onOut);
  };
};

/**
 * True while a text field has focus — on phones the on-screen keyboard is up.
 * The bottom tab bar hides then, so a page's primary button stays reachable.
 */
export function useTyping() {
  return useSyncExternalStore(subscribeFocus, () => typing, () => false);
}

/** Short haptic confirmation where supported (Android); a no-op elsewhere. */
export const buzz = (ms = 40) => {
  try {
    navigator.vibrate?.(ms);
  } catch {
    /* unsupported */
  }
};
