import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { finishTips, finishWelcome, rememberReturning, replayWalkthrough, shouldShowTips, skipWelcome, useTour } from "@/lib/tour";

beforeEach(() => window.localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe("walkthrough progress", () => {
  it("starts pending for a new browser and records each step", () => {
    const { result } = renderHook(() => useTour());
    expect(result.current).toEqual({ welcome: "pending", tips: {} });
    expect(shouldShowTips(result.current, "recorder")).toBe(false);
    act(() => finishWelcome());
    expect(result.current?.welcome).toBe("done");
    expect(shouldShowTips(result.current, "recorder")).toBe(true);
    act(() => finishTips("recorder"));
    expect(shouldShowTips(result.current, "recorder")).toBe(false);
    expect(shouldShowTips(result.current, "results")).toBe(true);
  });

  it("treats skipping as skipping everything, and replay as starting over", () => {
    const { result } = renderHook(() => useTour());
    act(() => skipWelcome());
    expect(result.current).toEqual({ welcome: "skipped", tips: { recorder: true, results: true } });
    expect(shouldShowTips(result.current, "results")).toBe(false);
    act(() => replayWalkthrough());
    expect(result.current).toEqual({ welcome: "pending", tips: {} });
  });

  it("does not interrupt someone who finished the earlier intro or already has presentations here", () => {
    window.localStorage.setItem("speakup-intro-done", "1");
    expect(renderHook(() => useTour()).result.current).toEqual({ welcome: "done", tips: { recorder: true, results: true } });
    window.localStorage.clear();
    rememberReturning();
    expect(window.localStorage.getItem("speakup-returning")).toBe("1");
    expect(renderHook(() => useTour()).result.current?.welcome).toBe("done");
  });

  it("ignores unreadable saved data", () => {
    window.localStorage.setItem("speakup-walkthrough", "{not json");
    expect(renderHook(() => useTour()).result.current).toEqual({ welcome: "pending", tips: {} });
    window.localStorage.setItem("speakup-walkthrough", JSON.stringify({ welcome: "odd", tips: 3 }));
    expect(renderHook(() => useTour()).result.current).toEqual({ welcome: "pending", tips: {} });
  });

  it("keeps progress for this visit when storage is blocked, and tolerates blocked writes", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
    const { result } = renderHook(() => useTour());
    expect(result.current?.welcome).toBe("pending");
    act(() => skipWelcome());
    expect(result.current?.welcome).toBe("skipped");
    expect(() => rememberReturning()).not.toThrow();
    vi.restoreAllMocks();
    // A successful save afterwards replaces the in-memory copy.
    act(() => replayWalkthrough());
    expect(result.current?.welcome).toBe("pending");
  });
});
