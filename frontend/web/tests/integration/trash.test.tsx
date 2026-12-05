import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ listTrash: vi.fn(), listDeletedProjects: vi.fn(), restoreProject: vi.fn(), owner: "owner-a" }));
vi.mock("@/lib/auth", () => ({ useAuth: () => ({ configured: true, user: { sub: mocks.owner } }) }));
vi.mock("@/lib/live-store", () => ({ useAppStore: () => ({
  listTrash: mocks.listTrash, listDeletedProjects: mocks.listDeletedProjects, restoreProject: mocks.restoreProject, projects: [],
}) }));
vi.mock("@/components/RecordingActions", () => ({ RecordingActions: () => <span>Restore controls</span> }));
import TrashPage from "@/app/trash/page";
afterEach(() => {
  cleanup(); mocks.listTrash.mockReset(); mocks.listDeletedProjects.mockReset(); mocks.restoreProject.mockReset(); mocks.owner = "owner-a";
});
beforeEach(() => { mocks.listDeletedProjects.mockResolvedValue([]); });
it("handles failed loads, filtered empty pages, pagination and account changes", async () => {
  mocks.listTrash.mockRejectedValueOnce(new Error("Offline")).mockResolvedValueOnce({ items: [], next_cursor: "next" }).mockResolvedValueOnce({
    items: [{ recording_id: "deleted", project_id: "p", created_at: "2026-01-01", status: "DELETED", recovery_until: "2027-01-01" }],
  }).mockResolvedValueOnce({ items: [] });
  const view = render(<TrashPage />);
  expect(await screen.findByText("Offline")).toBeTruthy();
  fireEvent.click(screen.getByText("Try again"));
  fireEvent.click(await screen.findByText("Load more"));
  expect(await screen.findByText("Restore controls")).toBeTruthy();
  expect(mocks.listTrash).toHaveBeenLastCalledWith("next");
  mocks.owner = "owner-b";
  view.rerender(<TrashPage />);
  expect(await screen.findByText("Trash is empty.")).toBeTruthy();
  expect(screen.queryByText("Restore controls")).toBeNull();
  await waitFor(() => expect(mocks.listTrash).toHaveBeenLastCalledWith(undefined));
});

it("lists deleted presentations, names their trashed attempts, and restores them", async () => {
  const deletedProject = { project_id: "gone", project_title: "Thesis defence", created_at: "2026-11-01", deleted_at: "2026-12-01", recovery_until: "2099-01-01" };
  const expiredProject = { project_id: "old", project_title: "Old talk", created_at: "2026-01-01", deleted_at: "2026-01-02", recovery_until: "2026-02-01" };
  mocks.listDeletedProjects.mockResolvedValueOnce([deletedProject, expiredProject]).mockResolvedValue([]);
  mocks.listTrash.mockResolvedValueOnce({
    items: [{ recording_id: "take-1", project_id: "gone", created_at: "2026-11-02", status: "DELETED", recovery_until: "2099-01-01" }],
  }).mockResolvedValue({ items: [] });
  mocks.restoreProject.mockResolvedValue(undefined);
  render(<TrashPage />);
  expect(await screen.findByRole("heading", { name: "Deleted presentations" })).toBeTruthy();
  // The trashed attempt shows its deleted presentation's title, not a raw ID.
  expect(await screen.findByText(/Thesis defence · Recording/)).toBeTruthy();
  expect((screen.getByRole("button", { name: "Restore presentation Old talk" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Restore presentation Thesis defence" }));
  await waitFor(() => expect(mocks.restoreProject).toHaveBeenCalledWith("gone"));
  // The recording list reloads, so restored attempts leave Trash.
  expect(await screen.findByText("Trash is empty.")).toBeTruthy();
});

it("shows a restore failure without hiding the presentation", async () => {
  const project = { project_id: "gone", project_title: "Thesis defence", created_at: "2026-11-01", deleted_at: "2026-12-01", recovery_until: "2099-01-01" };
  mocks.listDeletedProjects.mockResolvedValue([project]);
  mocks.listTrash.mockResolvedValue({ items: [] });
  mocks.restoreProject.mockRejectedValue(new Error("project recovery window has expired"));
  render(<TrashPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Restore presentation Thesis defence" }));
  expect(await screen.findByText("project recovery window has expired")).toBeTruthy();
  expect(screen.getByText("Thesis defence")).toBeTruthy();
});
