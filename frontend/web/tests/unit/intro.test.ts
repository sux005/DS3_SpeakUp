import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { rememberReturning, setIntroDone, useIntroDone } from "@/lib/intro";

afterEach(() => {
  vi.restoreAllMocks();
  act(() => setIntroDone(false));
  window.localStorage.clear();
});

describe("intro completion", () => {
  it("remembers completion in this browser and can be reset for a replay", () => {
    const { result } = renderHook(() => useIntroDone());
    expect(result.current).toBe(false);
    act(() => setIntroDone(true));
    expect(result.current).toBe(true);
    expect(window.localStorage.getItem("speakup-intro-done")).toBe("1");
    act(() => setIntroDone(false));
    expect(result.current).toBe(false);
    expect(window.localStorage.getItem("speakup-intro-done")).toBeNull();
  });

  it("remembers that this browser has presentations, and tolerates blocked storage", () => {
    rememberReturning();
    expect(window.localStorage.getItem("speakup-returning")).toBe("1");
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
    expect(() => rememberReturning()).not.toThrow();
  });

  it("still dismisses for this visit when browser storage is blocked", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
    const { result } = renderHook(() => useIntroDone());
    expect(result.current).toBe(false);
    act(() => setIntroDone(true));
    expect(result.current).toBe(true);
  });
});
