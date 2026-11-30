import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GuideIntro, type GuideMessage } from "@/components/GuideIntro";

const messages: GuideMessage[] = [
  { title: "First title", body: "First message body." },
  { title: "Second title", body: "Second message body." },
];

function visibleBody(container: HTMLElement) {
  return container.querySelector("[data-guide-body]")!.textContent;
}

function mockReducedMotion(reduce: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: reduce && query.includes("reduce"), media: query, addEventListener() {}, removeEventListener() {} }));
}

describe("GuideIntro", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockReducedMotion(false);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("gives screen readers each whole message while the visible text appears gradually", () => {
    const { container } = render(<GuideIntro messages={messages} onFinish={vi.fn()} />);
    const live = container.querySelector('[aria-live="polite"]')!;
    expect(live.textContent).toBe("First titleFirst message body.");
    expect(screen.getByRole("heading", { name: "First title" })).toBeTruthy();
    expect(visibleBody(container)).toBe("");
    act(() => vi.advanceTimersByTime(22 * 5));
    expect(visibleBody(container)).toBe("First");
    expect(live.textContent).toBe("First titleFirst message body.");
  });

  it("focuses nothing when it first appears, and never advances on its own", () => {
    const { container } = render(<GuideIntro messages={messages} onFinish={vi.fn()} />);
    expect(document.activeElement).toBe(document.body);
    act(() => vi.advanceTimersByTime(60_000));
    expect(visibleBody(container)).toBe("First message body.");
    expect(screen.getByText("1 of 2")).toBeTruthy();
  });

  it("shows the rest of a message on the first Next, and moves on with the second", () => {
    const { container } = render(<GuideIntro messages={messages} onFinish={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(visibleBody(container)).toBe("First message body.");
    expect(screen.getByText("1 of 2")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByText(/2 of 2/)).toBeTruthy();
    expect(visibleBody(container)).toBe("");
    expect(container.querySelector('[aria-live="polite"]')!.textContent).toBe("Second titleSecond message body.");
  });

  it("shows the whole message when the text itself is clicked", () => {
    const { container } = render(<GuideIntro messages={messages} onFinish={vi.fn()} />);
    fireEvent.click(container.querySelector('[aria-hidden="true"]')!);
    expect(visibleBody(container)).toBe("First message body.");
    expect(screen.getByText("1 of 2")).toBeTruthy();
  });

  it("finishes after the last message, and Skip finishes at any point", () => {
    const onFinish = vi.fn();
    const { unmount } = render(<GuideIntro messages={messages} onFinish={onFinish} />);
    fireEvent.click(screen.getByRole("button", { name: "Skip intro" }));
    expect(onFinish).toHaveBeenCalledOnce();
    unmount();
    onFinish.mockClear();
    render(<GuideIntro messages={messages} onFinish={onFinish} />);
    const next = screen.getByRole("button", { name: "Next" });
    fireEvent.click(next);
    fireEvent.click(next);
    fireEvent.click(next);
    expect(onFinish).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Got it" }));
    expect(onFinish).toHaveBeenCalledOnce();
  });

  it("shows each message at once with reduced motion", () => {
    mockReducedMotion(true);
    const { container } = render(<GuideIntro messages={messages} onFinish={vi.fn()} />);
    expect(visibleBody(container)).toBe("First message body.");
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(visibleBody(container)).toBe("Second message body.");
  });

  it("moves focus into the box when it is opened on request", () => {
    render(<GuideIntro messages={messages} onFinish={vi.fn()} focusOnOpen />);
    expect(document.activeElement).toBe(screen.getByRole("region", { name: "First title" }));
  });
});
