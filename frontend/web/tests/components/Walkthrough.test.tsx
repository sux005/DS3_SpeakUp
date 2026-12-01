import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Coachmarks, ContextTips, RECORDER_TIPS, SceneGuide, type CoachStep } from "@/components/Walkthrough";
import { finishWelcome } from "@/lib/tour";

function motion(reduce: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: reduce && query.includes("reduce"), media: query, addEventListener() {}, removeEventListener() {} }));
}

const messages = [{ title: "First", body: "First body text." }, { title: "Second", body: "Second body." }];
const body = (root: HTMLElement) => root.querySelector("[data-guide-body]")!.textContent;

beforeEach(() => {
  window.localStorage.clear();
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value(this: HTMLDialogElement) { this.setAttribute("open", ""); } });
});
afterEach(() => {
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("SceneGuide", () => {
  const guide = () => screen.getByRole("region", { name: "Welcome from your guide" });

  it("reveals text gradually, finishes it on the first activation, and only advances on the next", () => {
    vi.useFakeTimers();
    motion(false);
    const onStart = vi.fn();
    render(<SceneGuide messages={messages} onStart={onStart} onSkip={vi.fn()} />);
    const root = guide();
    expect(within(root).getByRole("heading", { name: "First" })).toBeTruthy();
    expect(body(root)).toBe("");
    act(() => vi.advanceTimersByTime(22 * 5));
    expect(body(root)).toBe("First");
    // Screen readers get the whole message, title first, in a polite live region that
    // is filled just after it appears (text present on insertion is often not read).
    const live = root.querySelector('[aria-live="polite"]')!;
    expect(live.textContent).toBe("");
    act(() => vi.advanceTimersByTime(60));
    expect(live.textContent).toBe("First. First body text.");
    fireEvent.click(within(root).getByRole("button", { name: "Next" }));
    expect(body(root)).toBe("First body text.");
    expect(within(root).getByText("1 of 2")).toBeTruthy();
    fireEvent.click(within(root).getByRole("button", { name: "Next" }));
    expect(within(root).getByText("2 of 2")).toBeTruthy();
    // Nothing advances on its own.
    act(() => vi.advanceTimersByTime(60_000));
    expect(within(root).getByText("2 of 2")).toBeTruthy();
    expect(onStart).not.toHaveBeenCalled();
    fireEvent.click(within(root).getByRole("button", { name: "Show me around" }));
    expect(onStart).toHaveBeenCalledOnce();
  });

  it("finishes the message when the text itself is clicked", () => {
    vi.useFakeTimers();
    motion(false);
    render(<SceneGuide messages={messages} onStart={vi.fn()} onSkip={vi.fn()} />);
    fireEvent.click(guide().querySelector('[data-guide-body].cursor-pointer')!);
    expect(body(guide())).toBe("First body text.");
  });

  it("is part of the page, not a modal, and never takes focus on a first visit", () => {
    motion(true);
    render(<><button type="button">Elsewhere</button><SceneGuide messages={messages} onStart={vi.fn()} onSkip={vi.fn()} /></>);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(document.body);
  });

  it("focuses its message when replayed, and announces only the body so the title is not read twice", async () => {
    motion(true);
    render(<SceneGuide messages={messages} onStart={vi.fn()} onSkip={vi.fn()} focusOnOpen />);
    expect(document.activeElement).toBe(within(guide()).getByRole("heading", { name: "First" }));
    await waitFor(() => expect(guide().querySelector('[aria-live="polite"]')!.textContent).toBe("First body text."));
    fireEvent.click(within(guide()).getByRole("button", { name: "Next" }));
    // Focus stays on Next, so a later message brings its title along.
    expect(guide().querySelector('[aria-live="polite"]')!.textContent).toBe("Second. Second body.");
  });

  it("ignores a held key repeating, so one long press cannot finish and then start the tour", () => {
    motion(true);
    render(<SceneGuide messages={messages} onStart={vi.fn()} onSkip={vi.fn()} />);
    const next = within(guide()).getByRole("button", { name: "Next" });
    const repeated = new KeyboardEvent("keydown", { key: "Enter", repeat: true, bubbles: true, cancelable: true });
    next.dispatchEvent(repeated);
    expect(repeated.defaultPrevented).toBe(true);
    const fresh = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    next.dispatchEvent(fresh);
    expect(fresh.defaultPrevented).toBe(false);
  });

  it("shows text at once with reduced motion, and skips on Escape, Skip intro or Got it", () => {
    motion(true);
    const onSkip = vi.fn();
    render(<SceneGuide messages={messages} onStart={vi.fn()} onSkip={onSkip} />);
    const root = guide();
    expect(body(root)).toBe("First body text.");
    fireEvent.keyDown(within(root).getByRole("button", { name: "Next" }), { key: "Escape" });
    fireEvent.click(within(root).getByRole("button", { name: "Skip intro" }));
    fireEvent.click(within(root).getByRole("button", { name: "Next" }));
    fireEvent.click(within(root).getByRole("button", { name: "Got it" }));
    expect(onSkip).toHaveBeenCalledTimes(3);
  });
});

describe("Coachmarks", () => {
  const steps: CoachStep[] = [
    { target: "one", title: "One", body: "About one." },
    { target: "missing", title: "Missing", body: "Not on the page." },
    { target: "two", title: "Two", body: "About two." },
  ];

  it("outlines each real control in turn, leaves out missing ones, and supports Back", async () => {
    motion(true);
    const onDone = vi.fn();
    render(<><button data-tour="one">One control</button><button data-tour="two">Two control</button><Coachmarks steps={steps} onDone={onDone} /></>);
    const panel = await screen.findByRole("region", { name: "Guide tips" });
    expect(within(panel).getByText("1 of 2")).toBeTruthy();
    await waitFor(() => expect(screen.getByText("One control").getAttribute("data-tour-active")).toBe("true"));
    await waitFor(() => expect(document.activeElement).toBe(within(panel).getByRole("heading", { name: "One" })));
    fireEvent.click(within(panel).getByRole("button", { name: "Next" }));
    expect(screen.getByText("Two control").getAttribute("data-tour-active")).toBe("true");
    expect(screen.getByText("One control").hasAttribute("data-tour-active")).toBe(false);
    const back = within(panel).getByRole("button", { name: "Back" });
    back.focus();
    fireEvent.click(back);
    // Back is gone on the first step, so focus moves to the panel's title instead of the page.
    await waitFor(() => expect(document.activeElement).toBe(within(panel).getByRole("heading", { name: "One" })));
    fireEvent.keyDown(panel, { key: "Escape" });
    expect(onDone).toHaveBeenCalledWith("skipped");
  });

  it("finishes straight away when none of its controls are on the page", async () => {
    const onDone = vi.fn();
    render(<Coachmarks steps={steps} onDone={onDone} />);
    await vi.waitFor(() => expect(onDone).toHaveBeenCalledWith("finished"));
  });
});

describe("ContextTips", () => {
  function Recorder({ ready }: { ready: boolean }) {
    return <><button data-tour="record">Record audio</button><section data-tour="recorder" /><ContextTips area="recorder" steps={RECORDER_TIPS} ready={ready} /></>;
  }

  it("waits for a finished welcome, never takes focus, and shows once", async () => {
    motion(true);
    const { unmount } = render(<Recorder ready />);
    expect(screen.queryByRole("region", { name: "Tips" })).toBeNull();
    unmount();
    act(() => finishWelcome());
    const view = render(<Recorder ready />);
    const panel = await screen.findByRole("region", { name: "Tips" });
    expect(document.activeElement).toBe(document.body);
    expect(within(panel).getByRole("heading", { name: "Record" })).toBeTruthy();
    fireEvent.click(within(panel).getByRole("button", { name: "Skip tips" }));
    expect(screen.queryByRole("region", { name: "Tips" })).toBeNull();
    view.unmount();
    render(<Recorder ready />);
    expect(screen.queryByRole("region", { name: "Tips" })).toBeNull();
  });

  it("counts starting to use the area as done, and stays hidden while it is busy", async () => {
    motion(true);
    act(() => finishWelcome());
    const { rerender } = render(<Recorder ready />);
    await screen.findByRole("region", { name: "Tips" });
    rerender(<Recorder ready={false} />);
    expect(screen.queryByRole("region", { name: "Tips" })).toBeNull();
    await vi.waitFor(() => expect(JSON.parse(window.localStorage.getItem("speakup-walkthrough")!).tips.recorder).toBe(true));
    rerender(<Recorder ready />);
    expect(screen.queryByRole("region", { name: "Tips" })).toBeNull();
  });
});
