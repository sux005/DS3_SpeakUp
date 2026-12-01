"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";

/**
 * One Help control instead of separate links: a disclosure button that opens two
 * choices, the written workflow ("How SpeakUp works") and the interactive
 * walkthrough ("Show me around"). It is a plain disclosure (a button and a
 * list), so it works with Tab and Enter like any other link or button. Escape
 * a click elsewhere or tabbing out closes it, and Escape returns focus to the button.
 * The Rubric stays a separate, always visible link in the site navigation.
 */
export function HelpMenu({ onShowAround, canShowAround = true }: {
  onShowAround: () => void;
  /** False while the walkthrough cannot start, such as with a recorder open. */
  canShowAround?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  return (
    <div
      ref={rootRef}
      className="relative"
      // Tabbing out of the menu closes it, like clicking elsewhere.
      onBlur={(event) => {
        if (open && !rootRef.current?.contains(event.relatedTarget as Node | null)) setOpen(false);
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) {
          event.stopPropagation();
          setOpen(false);
          buttonRef.current?.focus();
        }
      }}
    >
      <button
        ref={buttonRef}
        type="button"
        data-tour="help"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen((value) => !value)}
        className="nav-link -ml-2 min-h-11 cursor-pointer gap-1.5 px-2 font-semibold text-ink underline-offset-4 on-dark:text-cream"
      >
        Help <span aria-hidden="true" className={`rubric-chevron inline-block text-sm no-underline ${open ? "rotate-180" : ""}`}>▾</span>
      </button>
      {open && (
        <ul id={listId} data-surface="dark" className="appear frame-panel absolute top-full left-0 z-30 mt-2 flex w-64 flex-col rounded-xl p-2">
          <li>
            <Link href="/how-it-works" onClick={() => setOpen(false)}
              className="flex min-h-11 flex-col justify-center rounded-lg px-3 py-2 text-cream hover:bg-night-soft">
              <span className="font-semibold">How SpeakUp works</span>
              <span className="text-sm text-cream/80">Each step, from recording to review</span>
            </Link>
          </li>
          {canShowAround && (
            <li>
              <button type="button" onClick={() => { setOpen(false); onShowAround(); }}
                className="flex min-h-11 w-full cursor-pointer flex-col justify-center rounded-lg px-3 py-2 text-left text-cream hover:bg-night-soft">
                <span className="font-semibold">Show me around</span>
                <span className="text-sm text-cream/80">A short guided walkthrough</span>
              </button>
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
