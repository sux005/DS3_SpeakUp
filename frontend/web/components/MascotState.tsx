import type { ReactNode } from "react";
import { PixelGuide } from "@/components/PixelGuide";

type Tone = "loading" | "error" | "plain";

// The mascot image never changes with the state. A small badge beside it does.
function Cue({ tone }: { tone: Tone }) {
  if (tone === "loading") {
    return (
      <span aria-hidden="true" className="analyzing-dots absolute -top-1 -right-3 flex h-7 items-center gap-1 rounded-full border-2 border-outline bg-card px-2">
        {[0, 1, 2].map((dot) => <span key={dot} className="size-1.5 rounded-full bg-ink" />)}
      </span>
    );
  }
  if (tone === "error") {
    return (
      <span aria-hidden="true" className="absolute -top-1 -right-3 flex size-8 items-center justify-center rounded-full border-2 border-outline bg-card">
        <svg viewBox="0 0 24 24" className="size-[18px]" fill="none">
          <path d="M12 3.5 21.5 20h-19Z" className="fill-amber stroke-outline" strokeWidth="2" strokeLinejoin="round" />
          <path d="M12 10v4.5M12 17.2v.1" className="stroke-outline" strokeWidth="2.2" strokeLinecap="round" />
        </svg>
      </span>
    );
  }
  return null;
}

/**
 * A small mascot moment for loading, empty, error and unavailable states.
 * `busy` is the compact loading row; otherwise it is a centred panel with an
 * optional line of detail and actions (pass buttons as children). The text
 * always carries the meaning; the mascot and its badge are decoration.
 */
export function MascotState({
  tone = "plain",
  message,
  detail,
  busy,
  children,
}: {
  tone?: Tone;
  message: string;
  detail?: ReactNode;
  busy?: boolean;
  children?: ReactNode;
}) {
  if (busy) {
    return (
      <div role="status" className="flex items-center gap-4 py-4">
        <PixelGuide className="w-14 shrink-0" sizes="56px" />
        <p className="text-[15px] text-muted">{message}</p>
      </div>
    );
  }
  return (
    // The same framed navy panel as the guide and the recorder: portrait beside the message.
    <div data-surface="dark" className="frame-panel flex w-full flex-col items-center gap-5 rounded-md px-6 py-8 text-center sm:flex-row sm:items-start sm:gap-7 sm:p-8 sm:text-left">
      <span className="relative shrink-0">
        <span aria-hidden="true" className="frame-portrait block w-24 p-1.5 sm:w-28"><PixelGuide className="w-full" sizes="112px" /></span>
        <Cue tone={tone} />
      </span>
      <div className="flex min-w-0 flex-col items-center gap-2 sm:items-start sm:pt-2">
        <p className="font-display text-2xl font-bold text-cream">{message}</p>
        {detail && <p className="max-w-md text-cream/85">{detail}</p>}
        {children && <div className="mt-3 flex flex-wrap justify-center gap-3 sm:justify-start">{children}</div>}
      </div>
    </div>
  );
}
