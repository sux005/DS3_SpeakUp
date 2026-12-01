import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RubricScore } from "@/components/RubricScore";
import RubricPage from "@/app/rubric/page";
import { AudioReviewPlayer } from "@/components/AudioReviewPlayer";
vi.mock("next/form", () => ({ default: ({ children }: { children: React.ReactNode }) => <form>{children}</form> }));
beforeEach(() => {
  Object.defineProperty(HTMLMediaElement.prototype, "play", { configurable: true, value: vi.fn().mockResolvedValue(undefined) });
  Object.defineProperty(HTMLMediaElement.prototype, "pause", { configurable: true, value: vi.fn() });
});
describe("preserved MVP features", () => {
  it("keeps rubric bands and review controls accessible", () => {
    render(<RubricPage />);
    expect(screen.getByRole("heading", { name: "The Rubric" })).toBeTruthy();
    expect(screen.getAllByRole("table")).toHaveLength(3);
    render(<><RubricScore score={null} /><RubricScore score={3} /></>);
    expect(screen.getByText("Not scored (under 60 s of speaking time)")).toBeTruthy();
  });
  it("replays a clicked transcript position even when it repeats", async () => {
    const onTimeChange = vi.fn();
    const { rerender } = render(<AudioReviewPlayer audioUrl="blob:test" moments={[]} onTimeChange={onTimeChange} />);
    rerender(<AudioReviewPlayer audioUrl="blob:test" moments={[]} onTimeChange={onTimeChange} seekRequest={{ seconds: 2 }} />);
    await waitFor(() => expect(HTMLMediaElement.prototype.play).toHaveBeenCalled());
    expect(document.querySelector("audio")!.currentTime).toBe(2);
    rerender(<AudioReviewPlayer audioUrl="blob:test" moments={[]} onTimeChange={onTimeChange} seekRequest={{ seconds: 2 }} />);
    await waitFor(() => expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(2));
  });
});
