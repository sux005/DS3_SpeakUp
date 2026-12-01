"use client";

import { useEffect, useRef, useState } from "react";
import { Button, ButtonLink } from "@/components/Button";
import { PageHeading, PageShell } from "@/components/PageHeading";
import { RecordingActions } from "@/components/RecordingActions";
import { useAppStore } from "@/lib/live-store";
import { useAuth } from "@/lib/auth";
import type { Recording } from "@/lib/types";

export default function TrashPage() {
  const { user, configured } = useAuth();
  return <PageShell><PageHeading title="Trash" subtitle="Deleted recordings and recovery" crumb="ALL PRESENTATIONS" crumbHref="/" />
    {configured && !user ? <><p>Sign in to view your deleted recordings.</p><ButtonLink href="/login">Sign in</ButtonLink></> : <TrashContents key={user?.sub ?? "demo"} />}
  </PageShell>;
}

function TrashContents() {
  const store = useAppStore();
  const list = useRef(store.listTrash);
  useEffect(() => { list.current = store.listTrash; }, [store.listTrash]);
  const [items, setItems] = useState<Recording[]>([]);
  const [cursor, setCursor] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [loadMore, setLoadMore] = useState(false);
  const nextPage = useRef<string | undefined>(undefined);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (store.ready === false) return;
    let active = true;
    list.current(nextPage.current).then((page) => {
      if (!active) return;
      setItems((previous) => loadMore ? [...previous, ...page.items.filter((r) => !previous.some((p) => p.recording_id === r.recording_id))] : page.items);
      setCursor(page.next_cursor);
      setError(null);
    }).catch((failure) => {
      if (active) setError(failure instanceof Error ? failure.message : "Trash could not load.");
    }).finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [attempt, loadMore, store.ready]);
  function reload(more = false) {
    nextPage.current = more ? cursor : undefined;
    setLoadMore(more); setBusy(true); setAttempt((n) => n + 1);
    if (!more) heading.current?.focus();
  }
  return <section className="w-full" aria-label="Deleted recordings">
    <h2 ref={heading} tabIndex={-1} className="font-display text-xl">Deleted recordings</h2>
    <p className="my-3 text-muted">Restore a take before its recovery deadline. Permanent deletion cannot be undone.</p>
    {busy && <p role="status">Loading Trash…</p>}
    {error && <div role="alert"><p>{error}</p><Button disabled={busy} onClick={() => reload(loadMore)}>Try again</Button></div>}
    {!busy && !error && !items.length && !cursor && <p>Trash is empty.</p>}
    <ul>{items.map((recording) => <li key={recording.recording_id} className="border-t border-line py-5">
      <h3 className="font-semibold break-words">{store.projects.find((p) => p.project_id === recording.project_id)?.project_title ?? recording.project_id} · Recording {recording.created_at}</h3>
      <p className="my-2 break-all text-sm">ID: {recording.recording_id}</p>
      <p className="mb-3 text-sm">{recording.recovery_until ? `Recover before ${new Date(recording.recovery_until).toLocaleString()}` : "Recovery deadline unavailable."}</p>
      <RecordingActions recording={recording} label={`Recording ${recording.recording_id}`} onChanged={() => reload()} />
    </li>)}</ul>
    {cursor && !error && <Button disabled={busy} onClick={() => reload(true)}>Load more</Button>}
  </section>;
}
