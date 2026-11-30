"use client";

import { useSyncExternalStore } from "react";

// Whether this browser has finished or skipped the guide's introduction.
// Stored locally like the theme; it is a convenience, not account data.
const KEY = "speakup-intro-done";
const EVENT = "speakup-intro-change";
// Kept in memory too, so dismissing works for this visit when storage is blocked.
let doneThisVisit = false;

function subscribe(callback: () => void) {
  window.addEventListener(EVENT, callback);
  window.addEventListener("storage", callback);
  return () => {
    window.removeEventListener(EVENT, callback);
    window.removeEventListener("storage", callback);
  };
}

function read(): boolean {
  if (doneThisVisit) return true;
  try {
    return window.localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

/** True once the intro was finished or skipped; null during server rendering, when it is unknown. */
export function useIntroDone(): boolean | null {
  return useSyncExternalStore(subscribe, read, () => null);
}

/**
 * Remember that this browser has presentations, so the home page's first paint
 * (before data loads) uses the compact hero instead of reserving the guide's space.
 */
export function rememberReturning() {
  try {
    window.localStorage.setItem("speakup-returning", "1");
  } catch {
    // Without storage the hero may resize once on load; nothing else depends on it.
  }
}

export function setIntroDone(done: boolean) {
  doneThisVisit = done;
  try {
    if (done) window.localStorage.setItem(KEY, "1");
    else window.localStorage.removeItem(KEY);
  } catch {
    // Without storage the intro simply shows again next visit.
  }
  window.dispatchEvent(new Event(EVENT));
}
