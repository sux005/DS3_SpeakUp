"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Button, ButtonLink } from "@/components/Button";
import { PageHeading, PageShell } from "@/components/PageHeading";
import { RecordingActions } from "@/components/RecordingActions";
import { useAppStore } from "@/lib/live-store";
import { useAuth } from "@/lib/auth";
import type { Project, Recording } from "@/lib/types";

export default function TrashPage() {
  const { user, configured } = useAuth();
  // Restoring a presentation changes the recording list below, so it reloads.
  const [restores, setRestores] = useState(0);
  const [deletedTitles, setDeletedTitles] = useState<Record<string, string>>({});
  return <PageShell><PageHeading title="Trash" subtitle="Deleted presentations, recordings and recovery" crumb="ALL PRESENTATIONS" crumbHref="/" />
    {configured && !user ? <><p>Sign in to view your deleted recordings.</p><ButtonLink href="/login">Sign in</ButtonLink></> : <>
      <Suspense fallback={null}><TrashNotice /></Suspense>
      <DeletedPresentations key={`p-${user?.sub ?? "demo"}`} onRestored={() => setRestores((n) => n + 1)} onLoaded={setDeletedTitles} />
      <TrashContents key={`${user?.sub ?? "demo"}-${restores}`} deletedTitles={deletedTitles} />
    </>}
  </PageShell>;
}

function TrashNotice() {
  const notice = useSearchParams()?.get("notice");
  return notice === "presentation-trashed" ? <p role="status" className="text-sm text-teal">Presentation moved to Trash</p> : null;
}

/** Deleted presentations, including ones that never had an attempt, with Restore. */
function DeletedPresentations({ onRestored, onLoaded }: { onRestored: () => void; onLoaded: (titles: Record<string, string>) => void }) {
  const store = useAppStore();
  const listDeleted = useRef(store.listDeletedProjects);
  useEffect(() => { listDeleted.current = store.listDeletedProjects; }, [store.listDeletedProjects]);
  const [items, setItems] = useState<Project[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  // Read the clock when the list loads (never during prerender).
  const [now, setNow] = useState<number | null>(null);

  useEffect(() => {
    if (store.ready === false) return;
    let active = true;
    listDeleted.current().then((projects) => {
      if (!active) return;
      setNow(Date.now()); setItems(projects); setError(null);
      onLoaded(Object.fromEntries(projects.map((p) => [p.project_id, p.project_title])));
    })
      .catch((failure) => { if (active) setError(failure instanceof Error ? failure.message : "Deleted presentations could not load."); });
    return () => { active = false; };
    // onLoaded is a state setter from the page, stable across renders.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store.ready, attempt]);

  async function restore(project: Project) {
    setBusy(project.project_id); setError(null);
    try {
      await store.restoreProject(project.project_id);
      setItems((previous) => previous?.filter((item) => item.project_id !== project.project_id) ?? null);
      onRestored();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The presentation could not be restored.");
      setAttempt((n) => n + 1);
    } finally { setBusy(null); }
  }

  if (!error && (!items || items.length === 0)) return null;
  return <section className="w-full" aria-labelledby="deleted-presentations-heading">
    <h2 id="deleted-presentations-heading" className="font-display text-xl">Deleted presentations</h2>
    <p className="my-3 text-muted">Restoring a presentation also restores the attempts that were deleted with it.</p>
    {error && <p role="alert" className="text-rust">{error}</p>}
    <ul>{(items ?? []).map((project) => {
      const expired = !project.recovery_until || (now !== null && Date.parse(project.recovery_until) < now);
      return <li key={project.project_id} className="flex flex-wrap items-center justify-between gap-3 border-t border-line py-5">
        <div className="min-w-0">
          <h3 className="font-semibold break-words">{project.project_title}</h3>
          <p className="text-sm">{project.recovery_until ? `Recover before ${new Date(project.recovery_until).toLocaleString()}` : "Recovery deadline unavailable."}</p>
        </div>
        <button className="nav-link text-teal underline disabled:opacity-50" disabled={expired || busy !== null}
          aria-label={`Restore presentation ${project.project_title}`} onClick={() => void restore(project)}>
          {busy === project.project_id ? "Restoring…" : "Restore"}
        </button>
      </li>;
    })}</ul>
  </section>;
}

function TrashContents({ deletedTitles }: { deletedTitles: Record<string, string> }) {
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
      <h3 className="font-semibold break-words">{store.projects.find((p) => p.project_id === recording.project_id)?.project_title ?? deletedTitles[recording.project_id] ?? recording.project_id} · Recording {recording.created_at}</h3>
      <p className="my-2 break-all text-sm">ID: {recording.recording_id}</p>
      <p className="mb-3 text-sm">{recording.recovery_until ? `Recover before ${new Date(recording.recovery_until).toLocaleString()}` : "Recovery deadline unavailable."}</p>
      <RecordingActions recording={recording} label={`Recording ${recording.recording_id}`} onChanged={() => reload()} />
    </li>)}</ul>
    {cursor && !error && <Button disabled={busy} onClick={() => reload(true)}>Load more</Button>}
  </section>;
}
