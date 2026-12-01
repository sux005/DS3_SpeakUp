"use client";

import { useSyncExternalStore } from "react";

// The first-time walkthrough's progress, kept in this browser like the theme.
// It is a convenience, not account data: another browser or device starts fresh.
//
//   welcome   "pending" until the welcome is finished ("done") or skipped ("skipped").
//   tips      contextual steps already shown, by page area. They only appear after
//             a finished welcome; skipping the welcome skips them too.
export type TipArea = "recorder" | "results";
export type TourState = { welcome: "pending" | "done" | "skipped"; tips: Partial<Record<TipArea, true>> };

const KEY = "speakup-walkthrough";
const EVENT = "speakup-walkthrough-change";
// Older flags: the inline intro's completion, and a browser that already has presentations.
const LEGACY_INTRO = "speakup-intro-done";
const RETURNING = "speakup-returning";

// Used only when storage refuses a save, so the walkthrough still behaves for this visit.
let memory: string | null = null;

function readRaw(): string {
  const fresh = JSON.stringify({ welcome: "pending", tips: {} } satisfies TourState);
  try {
    const saved = window.localStorage.getItem(KEY);
    if (saved) return saved;
    // A save that storage refused earlier in this visit.
    if (memory !== null) return memory;
    // Someone who finished the earlier intro, or who already has presentations here,
    // is not interrupted: their welcome and tips count as done.
    if (window.localStorage.getItem(LEGACY_INTRO) === "1" || window.localStorage.getItem(RETURNING) === "1") {
      return JSON.stringify({ welcome: "done", tips: { recorder: true, results: true } } satisfies TourState);
    }
    return fresh;
  } catch {
    return memory ?? fresh;
  }
}

let cachedRaw = "";
let cachedState: TourState = { welcome: "pending", tips: {} };
function snapshot(): TourState {
  const raw = readRaw();
  if (raw !== cachedRaw) {
    cachedRaw = raw;
    try {
      const parsed = JSON.parse(raw) as Partial<TourState>;
      cachedState = {
        welcome: parsed.welcome === "done" || parsed.welcome === "skipped" ? parsed.welcome : "pending",
        tips: parsed.tips && typeof parsed.tips === "object" ? parsed.tips : {},
      };
    } catch {
      cachedState = { welcome: "pending", tips: {} };
    }
  }
  return cachedState;
}

function write(state: TourState) {
  const raw = JSON.stringify(state);
  memory = raw;
  try {
    window.localStorage.setItem(KEY, raw);
    memory = null;
  } catch {
    // Keep the in-memory copy for this visit.
  }
  window.dispatchEvent(new Event(EVENT));
}

function subscribe(callback: () => void) {
  window.addEventListener(EVENT, callback);
  window.addEventListener("storage", callback);
  return () => {
    window.removeEventListener(EVENT, callback);
    window.removeEventListener("storage", callback);
  };
}

/** The walkthrough's state; null while rendering on the server, when it is unknown. */
export function useTour(): TourState | null {
  return useSyncExternalStore(subscribe, snapshot, () => null);
}

export function finishWelcome() {
  write({ ...snapshot(), welcome: "done" });
}

/** Skipping the welcome also skips the contextual tips, so nobody is interrupted later. */
export function skipWelcome() {
  write({ welcome: "skipped", tips: { recorder: true, results: true } });
}

export function finishTips(area: TipArea) {
  const current = snapshot();
  write({ ...current, tips: { ...current.tips, [area]: true } });
}

/** Start over: the welcome is pending again, and each area's tips show again when reached. */
export function replayWalkthrough() {
  write({ welcome: "pending", tips: {} });
}

export function shouldShowTips(state: TourState | null, area: TipArea) {
  return state !== null && state.welcome === "done" && !state.tips[area];
}

/**
 * Remember that this browser has presentations, so a returning visitor here is
 * never shown the first-time welcome.
 */
export function rememberReturning() {
  try {
    window.localStorage.setItem(RETURNING, "1");
  } catch {
    // Without storage the welcome may show once; nothing else depends on it.
  }
}
