import { useEffect } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { DemoProvider, useDemoStore } from "@/lib/demo-store";
import type { Project, Recording, Take } from "@/lib/types";

const nav = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => nav }));

let store: ReturnType<typeof useDemoStore>;
function Probe() { const current = useDemoStore(); useEffect(() => { store = current; }, [current]); return null; }

beforeAll(() => {
  // jsdom has no modal dialog support.
  HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close ??= function close(this: HTMLDialogElement) { this.open = false; };
});
afterEach(() => { cleanup(); window.localStorage.clear(); vi.unstubAllGlobals(); nav.push.mockReset(); });

function seed(recordings: Recording[], projects: Project[] = [{ project_id: "p", project_title: "Talk", description: "", created_at: "2026-01-01" }]) {
  window.localStorage.setItem("speakup-frontend-demo-v1", JSON.stringify({ projects, recordings, reviews: {} }));
}

async function mount() {
  const view = render(<DemoProvider><Probe /></DemoProvider>);
  await waitFor(() => expect(store.ready).toBe(true));
  return view;
}

it("moves a presentation and its attempts to Trash and restores exactly those attempts", async () => {
  const fetch = vi.fn(() => { throw new Error("Demo must not contact AWS"); });
  vi.stubGlobal("fetch", fetch);
  seed([
    { project_id: "p", recording_id: "kept", created_at: "2026-01-02", status: "COMPLETE" },
    { project_id: "p", recording_id: "failed", created_at: "2026-01-03", status: "FAILED" },
    { project_id: "p", recording_id: "earlier", created_at: "2026-01-01", status: "COMPLETE" },
  ]);
  await mount();
  await act(async () => { await store.manageRecording(store.recordings.find((r) => r.recording_id === "earlier")!, "delete"); });

  let moved = 0;
  await act(async () => { moved = await store.deleteProject("p"); });
  expect(moved).toBe(2);
  expect(store.projects).toHaveLength(0);
  expect(store.recordings).toHaveLength(0);
  expect((await store.listDeletedProjects()).map((p) => p.project_id)).toEqual(["p"]);
  // Nothing is purged: all three attempts are recoverable in Trash.
  expect((await store.listTrash()).items).toHaveLength(3);

  await act(async () => { await store.restoreProject("p"); });
  expect(store.projects.map((p) => p.project_id)).toEqual(["p"]);
  expect(store.recordings.map((r) => r.recording_id).sort()).toEqual(["failed", "kept"]);
  expect(store.recordings.find((r) => r.recording_id === "failed")?.status).toBe("FAILED");
  // The attempt trashed before the presentation stays in Trash.
  expect((await store.listTrash()).items.map((r) => r.recording_id)).toEqual(["earlier"]);
  expect(fetch).not.toHaveBeenCalled();
});

it("deletes a presentation with zero attempts and refuses one that is still processing", async () => {
  seed(
    [{ project_id: "busy", recording_id: "r", created_at: "2026-01-01", status: "PROCESSING", demo_started_at: Date.now() }],
    [
      { project_id: "empty", project_title: "Never recorded", description: "", created_at: "2026-01-01" },
      { project_id: "busy", project_title: "In progress", description: "", created_at: "2026-01-01" },
    ],
  );
  await mount();
  await act(async () => { expect(await store.deleteProject("empty")).toBe(0); });
  expect(store.projects.map((p) => p.project_id)).toEqual(["busy"]);
  await expect(store.deleteProject("busy")).rejects.toThrow("finished processing");
  expect(store.projects.map((p) => p.project_id)).toEqual(["busy"]);
});

it("restoring a single attempt from a deleted presentation brings the presentation back", async () => {
  seed([{ project_id: "p", recording_id: "one", created_at: "2026-01-02", status: "COMPLETE" }]);
  await mount();
  await act(async () => { await store.deleteProject("p"); });
  const [trashed] = (await store.listTrash()).items;
  await act(async () => { await store.manageRecording(trashed, "restore"); });
  expect(store.projects.map((p) => p.project_id)).toEqual(["p"]);
  expect(store.recordings.map((r) => r.recording_id)).toEqual(["one"]);
});

it("confirms before deleting, explains recovery, keeps focus in the dialog and reports failures", async () => {
  const deleteProject = vi.fn().mockRejectedValueOnce(new Error("Wait until every attempt has finished processing")).mockResolvedValueOnce(2);
  vi.doMock("@/lib/live-store", () => ({ useAppStore: () => ({ deleteProject, limits: { deleted_recovery_days: 30 } }) }));
  vi.resetModules();
  const { PresentationActions } = await import("@/components/PresentationActions");
  const project: Project = { project_id: "p", project_title: "Thesis <defence>", description: "", created_at: "2026-01-01" };
  const takes = [
    { project_id: "p", recording_id: "a", created_at: "2026-01-01", status: "COMPLETE", take: 1 },
    { project_id: "p", recording_id: "b", created_at: "2026-01-02", status: "FAILED", take: 2 },
  ] as Take[];
  render(<PresentationActions project={project} takes={takes} />);
  fireEvent.click(screen.getByRole("button", { name: "Delete presentation" }));
  const dialog = screen.getByRole("dialog", { name: "Delete this presentation?" });
  // Titles render as text, never as markup.
  expect(dialog.textContent).toContain("Thesis <defence>");
  expect(dialog.textContent).toContain("2 attempts move to Trash");
  expect(dialog.textContent).toContain("30 days");
  expect(document.activeElement?.textContent).toBe("Cancel");
  // Cancel and Escape close without deleting and return focus to the opener.
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(deleteProject).not.toHaveBeenCalled();
  expect(document.activeElement?.textContent).toBe("Delete presentation");
  fireEvent.click(screen.getByRole("button", { name: "Delete presentation" }));
  fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));
  expect(deleteProject).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Delete presentation" }));
  fireEvent.click(screen.getByRole("button", { name: "Move to Trash" }));
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(nav.push).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Move to Trash" }));
  await waitFor(() => expect(nav.push).toHaveBeenCalledWith("/trash?notice=presentation-trashed"));
  expect(deleteProject).toHaveBeenCalledWith("p");
  vi.doUnmock("@/lib/live-store");
});

it("disables deletion while an attempt is processing", async () => {
  vi.doMock("@/lib/live-store", () => ({ useAppStore: () => ({ deleteProject: vi.fn(), limits: { deleted_recovery_days: 30 } }) }));
  vi.resetModules();
  const { PresentationActions } = await import("@/components/PresentationActions");
  render(<PresentationActions project={{ project_id: "p", project_title: "Talk", description: "", created_at: "2026-01-01" }}
    takes={[{ project_id: "p", recording_id: "a", created_at: "2026-01-01", status: "TRANSCRIBING", take: 1 } as Take]} />);
  expect((screen.getByRole("button", { name: "Delete presentation" }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText("Available when processing finishes")).toBeTruthy();
  vi.doUnmock("@/lib/live-store");
});
