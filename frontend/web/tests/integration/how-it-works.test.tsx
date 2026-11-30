import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({ default: ({ href, children, ...props }: { href: string; children: React.ReactNode }) => <a href={href} {...props}>{children}</a> }));

import HowItWorksPage from "@/app/how-it-works/page";

describe("How it works page", () => {
  it("walks through record, processing, review and practice as an ordered list", () => {
    render(<HowItWorksPage />);
    expect(screen.getByRole("heading", { level: 1, name: "How it works" })).toBeTruthy();
    const steps = within(screen.getByRole("list")).getAllByRole("listitem");
    expect(steps.map((step) => within(step).getByRole("heading").textContent)).toEqual([
      "Step 1: Record or upload", "Step 2: Processing", "Step 3: Review", "Step 4: Practice again",
    ]);
    expect(screen.getByText(/up to 10 minutes and 100 MB/)).toBeTruthy();
    expect(screen.getByText(/at least 60 seconds of speaking time/)).toBeTruthy();
  });

  it("sends scoring questions to the rubric and offers both starting points", () => {
    render(<HowItWorksPage />);
    expect(screen.getByRole("link", { name: "rubric" }).getAttribute("href")).toBe("/rubric");
    expect(screen.getByRole("link", { name: "Try a 2-minute practice speech" }).getAttribute("href")).toBe("/practice");
    expect(screen.getByRole("link", { name: "My presentations" }).getAttribute("href")).toBe("/");
  });
});
