import { useEffect } from "react";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { DemoProvider, useDemoStore } from "@/lib/demo-store";
import type { Recording } from "@/lib/types";

let store: ReturnType<typeof useDemoStore>;
function Probe() { const current = useDemoStore(); useEffect(() => { store = current; }, [current]); return null; }
afterEach(() => { cleanup(); window.localStorage.clear(); vi.unstubAllGlobals(); });

it("persists Trash across refresh, restores history, rejects stale revisions, and purges only after matching confirmation", async () => {
  const recording: Recording = { project_id: "p", recording_id: "r", created_at: "2026-01-01", status: "COMPLETE" };
  window.localStorage.setItem("speakup-frontend-demo-v1", JSON.stringify({
    projects: [{ project_id: "p", project_title: "Talk", description: "Goals", created_at: "2026-01-01" }],
    recordings: [recording], reviews: {},
  }));
  const fetch = vi.fn(() => { throw new Error("Demo must not contact AWS"); });
  vi.stubGlobal("fetch", fetch);
  let view = render(<DemoProvider><Probe /></DemoProvider>);
  await waitFor(() => expect(store.ready).toBe(true));
  await act(async () => { await store.manageRecording(recording, "delete"); });
  expect(store.recordings).toHaveLength(0);
  let trash = await store.listTrash();
  expect(trash.items[0].recovery_until).toBeTruthy();
  expect(store.projects).toHaveLength(1);
  view.unmount();
  view = render(<DemoProvider><Probe /></DemoProvider>);
  await waitFor(() => expect(store.ready).toBe(true));
  trash = await store.listTrash();
  expect(trash.items).toHaveLength(1);
  await expect(store.manageRecording(recording, "restore")).rejects.toThrow("changed");
  await act(async () => { await store.manageRecording(trash.items[0], "restore"); });
  expect(store.recordings).toHaveLength(1);
  await act(async () => { await store.manageRecording(store.recordings[0], "delete"); });
  trash = await store.listTrash();
  await expect(store.manageRecording(trash.items[0], "purge", "wrong")).rejects.toThrow("confirm");
  await act(async () => { await store.manageRecording(trash.items[0], "purge", "r"); });
  expect((await store.listTrash()).items).toHaveLength(0);
  expect(store.projects).toHaveLength(1);
  expect(fetch).not.toHaveBeenCalled();
  view.unmount();
});

it("rejects expired restoration and keeps active recordings protected", async () => {
  window.localStorage.setItem("speakup-frontend-demo-v1", JSON.stringify({
    projects: [], reviews: {},
    recordings: [
      { project_id: "p", recording_id: "expired", created_at: "2020-01-01", status: "DELETED", recovery_until: "2020-02-01" },
      { project_id: "p", recording_id: "active", created_at: "2020-01-01", status: "PROCESSING" },
    ],
  }));
  render(<DemoProvider><Probe /></DemoProvider>);
  await waitFor(() => expect(store.ready).toBe(true));
  await expect(store.manageRecording((await store.listTrash()).items[0], "restore")).rejects.toThrow("no longer");
  await expect(store.manageRecording(store.recordings[0], "delete")).rejects.toThrow("finish");
});
