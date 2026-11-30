import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Coachmarks, ContextTips, RECORDER_TIPS, WelcomeDialog, type CoachStep } from "@/components/Walkthrough";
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

describe("WelcomeDialog", () => {
  it("reveals text gradually, finishes it on the first activation, and only advances on the next", () => {
    vi.useFakeTimers();
    motion(false);
    const onStart = vi.fn();
    render(<WelcomeDialog messages={messages} onStart={onStart} onSkip={vi.fn()} />);
    const dialog = screen.getByRole("dialog", { name: "First" });
    expect(body(dialog)).toBe("");
    act(() => vi.advanceTimersByTime(22 * 5));
    expect(body(dialog)).toBe("First");
    // Screen readers get the whole message straight away, in a polite live region.
    expect(dialog.querySelector('[aria-live="polite"]')!.textContent).toBe("First body text.");
    fireEvent.click(within(dialog).getByRole("button", { name: "Next" }));
    expect(body(dialog)).toBe("First body text.");
    expect(within(dialog).getByText("1 of 2")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Next" }));
    expect(within(dialog).getByText("2 of 2")).toBeTruthy();
    // Nothing advances on its own.
    act(() => vi.advanceTimersByTime(60_000));
    expect(within(dialog).getByText("2 of 2")).toBeTruthy();
    expect(onStart).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Show me around" }));
    expect(onStart).toHaveBeenCalledOnce();
  });

  it("finishes the message when the text itself is clicked", () => {
    vi.useFakeTimers();
    motion(false);
    render(<WelcomeDialog messages={messages} onStart={vi.fn()} onSkip={vi.fn()} />);
    const dialog = screen.getByRole("dialog");
    fireEvent.click(dialog.querySelector('[data-guide-body].cursor-pointer')!);
    expect(body(dialog)).toBe("First body text.");
  });

  it("shows text at once with reduced motion, and skips on Escape or Skip", () => {
    motion(true);
    const onSkip = vi.fn();
    render(<WelcomeDialog messages={messages} onStart={vi.fn()} onSkip={onSkip} />);
    const dialog = screen.getByRole("dialog");
    expect(body(dialog)).toBe("First body text.");
    const cancel = new Event("cancel", { cancelable: true });
    fireEvent(dialog, cancel);
    expect(cancel.defaultPrevented).toBe(true);
    fireEvent.click(within(dialog).getByRole("button", { name: "Skip walkthrough" }));
    expect(onSkip).toHaveBeenCalledTimes(2);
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
    expect(screen.getByText("One control").getAttribute("data-tour-active")).toBe("true");
    expect(document.activeElement).toBe(within(panel).getByRole("heading", { name: "One" }));
    fireEvent.click(within(panel).getByRole("button", { name: "Next" }));
    expect(screen.getByText("Two control").getAttribute("data-tour-active")).toBe("true");
    expect(screen.getByText("One control").hasAttribute("data-tour-active")).toBe(false);
    fireEvent.click(within(panel).getByRole("button", { name: "Back" }));
    expect(within(panel).getByRole("heading", { name: "One" })).toBeTruthy();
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
