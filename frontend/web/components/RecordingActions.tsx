"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/Button";
import { useAppStore } from "@/lib/live-store";
import { isRemoved } from "@/lib/recordings";
import type { RecordingAction } from "@/lib/api";
import type { Recording } from "@/lib/types";

export function RecordingActions({ recording, label, onChanged, onDeleted }: {
  recording: Recording; label: string; onChanged?: () => void; onDeleted?: () => void;
}) {
  const store = useAppStore();
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const inFlight = useRef(false);
  const [action, setAction] = useState<RecordingAction | null>(null);
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (action) { dialog.current?.showModal(); cancel.current?.focus(); }
    else { if (dialog.current?.open) dialog.current.close(); opener.current?.focus(); }
  }, [action]);

  const [now] = useState(() => Date.now());
  if (recording.project_id === "example-project" || recording.recording_id.startsWith("example-")) return null;
  const removed = isRemoved(recording.status);
  const pending = recording.status === "PURGE_PENDING";
  const canDelete = ["COMPLETE", "FAILED", "AWAITING_UPLOAD", "UPLOADED"].includes(recording.status);
  const expired = !recording.recovery_until || Date.parse(recording.recovery_until) < now;
  function open(next: RecordingAction) {
    opener.current = document.activeElement as HTMLElement;
    setConfirmation(""); setError(null); setAction(next);
  }
  async function submit() {
    if (!action || inFlight.current || (action === "purge" && confirmation !== recording.recording_id)) return;
    inFlight.current = true; setBusy(true); setError(null);
    try {
      await store.manageRecording(recording, action, confirmation);
      setAction(null);
      onChanged?.();
      if (action === "delete") onDeleted?.();
      requestAnimationFrame(() => {
        if (!opener.current?.isConnected) {
          const heading = document.querySelector<HTMLElement>("main h1");
          heading?.setAttribute("tabindex", "-1");
          heading?.focus();
        }
      });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The request failed. Try again.");
      onChanged?.();
    } finally { inFlight.current = false; setBusy(false); }
  }
  const title = action === "purge" ? "Permanently delete recording?" : action === "restore" ? "Restore recording?" : "Move recording to Trash?";
  return (
    <span className="inline-flex flex-wrap gap-3">
      {removed ? <>
        <button className="nav-link text-teal underline disabled:opacity-50" disabled={pending || expired || busy} onClick={() => open("restore")}>Restore</button>
        <button className="nav-link text-rust underline" disabled={busy} onClick={() => open("purge")}>{pending ? "Retry permanent deletion" : "Delete permanently"}</button>
        {pending && <span role="status">Deletion pending. Restore is unavailable.</span>}
      </> : <Button variant="quiet" disabled={!canDelete || busy} title={!canDelete ? "Wait for processing to finish" : undefined} onClick={() => open("delete")}>Delete</Button>}
      <dialog ref={dialog} aria-label={title} onCancel={(event) => { event.preventDefault(); if (!busy) setAction(null); }}
        className="m-auto w-[min(92vw,34rem)] rounded-lg border-2 border-outline bg-card p-6 text-ink backdrop:bg-black/60">
        <h2 className="font-display text-xl font-bold">{title}</h2>
        <p className="my-3 break-words">{label}</p>
        <p className="mb-4 text-sm">
          {action === "purge" ? "This cannot be undone. The recording and its associated stored artifacts will be permanently removed."
            : action === "restore" ? "This take will return to its presentation."
            : `This moves the recording to Trash. You can restore it for ${store.limits.deleted_recovery_days} days. Trash shows the server's recovery deadline after deletion.`}
        </p>
        {action === "purge" && <label className="mb-4 flex flex-col gap-2 text-sm">
          Type this recording ID to confirm: <code className="break-all">{recording.recording_id}</code>
          <input className="rounded border border-line bg-card p-2" value={confirmation} onChange={(event) => setConfirmation(event.target.value)} disabled={busy} autoComplete="off" />
        </label>}
        {error && <p role="alert" className="mb-4 text-rust">{error}</p>}
        <div className="flex flex-wrap gap-3">
          <Button ref={cancel} variant="secondary" disabled={busy} onClick={() => setAction(null)}>Cancel</Button>
          <Button disabled={busy || (action === "purge" && confirmation !== recording.recording_id)} onClick={() => void submit()}>
            {busy ? "Working…" : action === "purge" ? "Delete permanently" : action === "restore" ? "Restore" : "Move to Trash"}
          </Button>
        </div>
      </dialog>
    </span>
  );
}
