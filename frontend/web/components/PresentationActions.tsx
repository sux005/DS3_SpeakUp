"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/Button";
import { useAppStore } from "@/lib/live-store";
import type { Project, Take } from "@/lib/types";

const FINISHED = ["COMPLETE", "FAILED", "AWAITING_UPLOAD", "UPLOADED"];

/**
 * Delete presentation, with a confirmation that says exactly what happens:
 * every attempt moves to Trash with the presentation, both stay recoverable for
 * the recovery window, and nothing is erased now. Refused while an attempt is
 * still processing, matching the server rule.
 */
export function PresentationActions({ project, takes }: { project: Project; takes: Take[] }) {
  const store = useAppStore();
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const inFlight = useRef(false);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) { dialog.current?.showModal(); cancel.current?.focus(); }
    else if (dialog.current?.open) { dialog.current.close(); opener.current?.focus(); }
  }, [open]);

  const processing = takes.some((take) => !FINISHED.includes(take.status));
  const attempts = takes.length;

  async function confirm() {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true); setError(null);
    try {
      await store.deleteProject(project.project_id);
      setOpen(false);
      router.push("/trash?notice=presentation-trashed");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The presentation could not be deleted. Try again.");
    } finally { inFlight.current = false; setBusy(false); }
  }

  return (
    <>
      <button ref={opener} type="button" disabled={processing} onClick={() => { setError(null); setOpen(true); }}
        aria-describedby={processing ? "delete-presentation-hint" : undefined}
        className="nav-link min-h-11 cursor-pointer text-[15px] font-semibold text-rust underline decoration-2 underline-offset-4 disabled:cursor-not-allowed disabled:opacity-50">
        Delete presentation
      </button>
      {processing && <span id="delete-presentation-hint" className="text-sm text-muted">Available when processing finishes</span>}
      <dialog ref={dialog} aria-labelledby="delete-presentation-title" onCancel={(event) => { event.preventDefault(); if (!busy) setOpen(false); }}
        className="m-auto w-[min(92vw,34rem)] rounded-lg border-2 border-outline bg-card p-6 text-ink backdrop:bg-black/60">
        <h2 id="delete-presentation-title" className="font-display text-xl font-bold">Delete this presentation?</h2>
        <p className="my-3 font-semibold break-words">{project.project_title}</p>
        <p className="mb-4 text-sm">
          {attempts === 0
            ? "It has no attempts. "
            : `Its ${attempts === 1 ? "attempt moves" : `${attempts} attempts move`} to Trash with it. `}
          You can restore the presentation{attempts ? " and those attempts" : ""} from Trash for {store.limits.deleted_recovery_days} days.
          After that they are permanently removed. Attempts already in Trash keep their own deadline.
        </p>
        {error && <p role="alert" className="mb-4 text-rust">{error}</p>}
        <div className="flex flex-wrap gap-3">
          <Button ref={cancel} variant="secondary" disabled={busy} onClick={() => setOpen(false)}>Cancel</Button>
          <Button disabled={busy} onClick={() => void confirm()}>{busy ? "Working…" : "Move to Trash"}</Button>
        </div>
      </dialog>
    </>
  );
}
