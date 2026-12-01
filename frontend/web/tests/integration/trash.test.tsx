import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ listTrash: vi.fn(), owner: "owner-a" }));
vi.mock("@/lib/auth", () => ({ useAuth: () => ({ configured: true, user: { sub: mocks.owner } }) }));
vi.mock("@/lib/live-store", () => ({ useAppStore: () => ({ listTrash: mocks.listTrash, projects: [] }) }));
vi.mock("@/components/RecordingActions", () => ({ RecordingActions: () => <span>Restore controls</span> }));
import TrashPage from "@/app/trash/page";
afterEach(() => { cleanup(); mocks.listTrash.mockReset(); mocks.owner = "owner-a"; });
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
