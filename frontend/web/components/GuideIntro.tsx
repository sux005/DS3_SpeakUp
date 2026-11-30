"use client";

import { useEffect, useRef, useState } from "react";
import { Mascot } from "@/components/Mascot";

export type GuideMessage = { title: string; body: string };

// About 45 characters a second: quick enough not to hold anyone up, and a
// click or the Next button always shows the rest at once.
const CHARACTER_MS = 22;

function prefersReducedMotion() {
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}

/**
 * The dinosaur guide's short introduction, in a framed dialogue box.
 *
 * - The body text appears gradually; activating the text or Next while it is
 *   appearing shows the whole message, and the next activation moves on.
 *   Nothing advances on its own.
 * - Screen readers get each complete message (a polite live region that only
 *   changes when the person moves on), never letter-by-letter updates.
 * - Reduced motion shows each message at once.
 * - Nothing is focused when the page loads. Focus moves to the box (visibly
 *   outlined) only when the person explicitly opens it again (`focusOnOpen`).
 * - Skip is always available, and the page's own actions stay usable.
 */
export function GuideIntro({
  messages,
  onFinish,
  focusOnOpen = false,
}: {
  messages: GuideMessage[];
  /** Called on Skip or after the last message. */
  onFinish: () => void;
  focusOnOpen?: boolean;
}) {
  const [index, setIndex] = useState(0);
  const message = messages[index];
  const last = index === messages.length - 1;
  const [shown, setShown] = useState(() => (prefersReducedMotion() ? message.body.length : 0));
  const revealing = shown < message.body.length;
  const boxRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (focusOnOpen) boxRef.current?.focus();
  }, [focusOnOpen]);

  useEffect(() => {
    if (!revealing) return;
    const timer = window.setInterval(() => {
      setShown((count) => Math.min(message.body.length, count + 1));
    }, CHARACTER_MS);
    return () => window.clearInterval(timer);
  }, [revealing, message.body.length]);

  function goTo(next: number) {
    setIndex(next);
    setShown(prefersReducedMotion() ? messages[next].body.length : 0);
  }

  function advance() {
    if (revealing) {
      setShown(message.body.length);
      return;
    }
    if (last) onFinish();
    else goTo(index + 1);
  }

  return (
    <section ref={boxRef} tabIndex={-1} aria-labelledby="guide-title" className="relative w-full pt-4 outline-none focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-mint">
      <p className="frame-tab absolute top-0 left-5 z-10">Your guide</p>
      <div data-surface="dark" className="frame-panel flex items-stretch gap-4 p-5 pt-7 sm:gap-6 sm:p-6 sm:pt-8">
        <div className="flex min-w-0 flex-1 flex-col gap-3">
          {/* The visible text appears gradually and is hidden from screen readers;
              the live region below carries each complete message instead. */}
          <div
            aria-hidden="true"
            className={revealing ? "cursor-pointer" : undefined}
            onClick={revealing ? advance : undefined}
          >
            <div className="flex items-center gap-3">
              <span className="frame-portrait w-14 shrink-0 p-1 sm:hidden"><Mascot className="w-full" sizes="56px" /></span>
              <p className="font-pixel text-xl leading-tight font-bold text-cream sm:text-2xl">{message.title}</p>
            </div>
            <p data-guide-body className="mt-2 min-h-[4.5em] max-w-2xl text-base leading-relaxed text-cream/90 sm:text-[17px]">
              {message.body.slice(0, shown)}
            </p>
          </div>
          <div aria-live="polite" className="sr-only">
            <h2 id="guide-title">{message.title}</h2>
            <p>{message.body}</p>
          </div>
          <div className="mt-auto flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
            <p className="text-sm text-cream/80">
              {index + 1} of {messages.length}
            </p>
            <div className="flex items-center gap-2">
              <button type="button" onClick={onFinish}
                className="min-h-11 cursor-pointer px-3 text-[15px] font-semibold text-cream underline-offset-4 hover:underline">
                Skip intro
              </button>
              <button type="button" onClick={advance}
                className="min-h-11 cursor-pointer px-3 text-[15px] font-semibold text-amber underline-offset-4 hover:underline">
                {last && !revealing ? "Got it" : "Next"} <span aria-hidden="true">→</span>
              </button>
            </div>
          </div>
        </div>
        <div aria-hidden="true" className="frame-portrait hidden w-32 shrink-0 self-end p-2 sm:block md:w-40">
          <Mascot className="w-full" sizes="160px" />
        </div>
      </div>
    </section>
  );
}
