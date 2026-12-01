import type { ReactNode } from "react";
import type { MascotState } from "@/components/Mascot";
import { PixelGuide } from "@/components/PixelGuide";

/**
 * The guide in a supporting role beside a task: its framed portrait, with an
 * optional speech bubble beside it on phones and above it on wider screens.
 * The bubble is ordinary text, so it is read out and resizes like any other.
 */
export function MascotCoach({ state, children }: { state: MascotState; children?: ReactNode }) {
  return (
    // On phones the portrait only appears with something to say, so it never sits alone above the controls.
    <div data-guide-coach className={`order-first flex shrink-0 items-center justify-end gap-4 md:order-none md:flex md:w-48 md:flex-col md:justify-start md:gap-5 ${children ? "" : "max-md:hidden"}`}>
      {children && <p className="speech-bubble min-w-0 flex-1 md:flex-none">{children}</p>}
      <div aria-hidden="true" data-pose={state} className="frame-portrait w-24 shrink-0 p-1.5 md:w-40 md:p-2">
        {/* One consistent character: the pixel guide, until matching pixel poses for
            recording and results exist (the state is kept for when they do). */}
        <PixelGuide flip className="w-full" sizes="(min-width: 768px) 160px, 96px" />
      </div>
    </div>
  );
}
