import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DuskScene } from "@/components/DuskScene";
import { SiteFooter } from "@/components/Scenery";

describe("Scenery", () => {
  it("keeps the artwork out of the accessibility tree", () => {
    const { container } = render(<DuskScene className="scene" />);
    const scene = container.querySelector(".scene")!;
    expect(scene.getAttribute("aria-hidden")).toBe("true");
    expect(screen.queryByRole("img")).toBeNull();
    expect(scene.querySelector("img")!.getAttribute("alt")).toBe("");
  });

  it("serves local, pre-sized crops: the full scene on wide screens and a portrait crop on phones", () => {
    const { container } = render(<DuskScene />);
    const source = container.querySelector("source")!;
    const image = container.querySelector("img")!;
    expect(source.getAttribute("media")).toBe("(max-width: 47.99rem)");
    expect(source.getAttribute("srcset")).toBe("/scenery/dusk-jungle-portrait-480.webp 480w, /scenery/dusk-jungle-portrait-768.webp 768w");
    expect(image.getAttribute("srcset")).toBe("/scenery/dusk-jungle-640.webp 640w, /scenery/dusk-jungle-1024.webp 1024w, /scenery/dusk-jungle-1536.webp 1536w");
    expect(image.getAttribute("src")).toBe("/scenery/dusk-jungle-1024.webp");
  });

  it("loads lazily unless it is the first screen, and sits on a fallback colour", () => {
    const { container, rerender } = render(<DuskScene />);
    expect(container.querySelector("img")!.getAttribute("loading")).toBe("lazy");
    rerender(<DuskScene eager position="50% 45%" />);
    const image = container.querySelector("img")!;
    expect(image.getAttribute("loading")).toBe("eager");
    expect(image.getAttribute("fetchpriority")).toBe("high");
    expect(image.style.objectPosition).toBe("50% 45%");
    expect(container.querySelector(".dusk-scene")).toBeTruthy();
  });

  it("hides the image if it fails, leaving the fallback colour instead of a broken-image box", () => {
    const { container } = render(<DuskScene />);
    const image = container.querySelector("img")!;
    expect(image.className).not.toContain("invisible");
    fireEvent.error(image);
    expect(image.className).toContain("invisible");
  });

  it("renders the footer with its credit and the build's data mode", () => {
    vi.stubEnv("NEXT_PUBLIC_SPEAKUP_API_URL", "");
    const { unmount } = render(<SiteFooter />);
    expect(screen.getByRole("contentinfo").textContent).toContain("DS3 at UC San Diego");
    expect(screen.getByText("LOCAL DEMO")).toBeTruthy();
    unmount();
    vi.stubEnv("NEXT_PUBLIC_SPEAKUP_API_URL", "/api/speakup");
    render(<SiteFooter />);
    expect(screen.getByText("LIVE SYNC")).toBeTruthy();
    vi.unstubAllEnvs();
  });
});
