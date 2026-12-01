import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { HelpMenu } from "@/components/HelpMenu";

vi.mock("next/link", () => ({ default: ({ href, children, ...props }: { href: string; children: React.ReactNode }) => <a href={href} {...props}>{children}</a> }));

describe("HelpMenu", () => {
  it("opens the written guide and the walkthrough from one Help button", () => {
    const onShowAround = vi.fn();
    render(<HelpMenu onShowAround={onShowAround} />);
    const help = screen.getByRole("button", { name: "Help" });
    expect(help.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(help);
    expect(help.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("link", { name: /How SpeakUp works/ }).getAttribute("href")).toBe("/how-it-works");
    fireEvent.click(screen.getByRole("button", { name: /Show me around/ }));
    expect(onShowAround).toHaveBeenCalledOnce();
    expect(screen.queryByRole("link", { name: /How SpeakUp works/ })).toBeNull();
  });

  it("closes on Escape (returning focus), on an outside click, and when focus leaves it", () => {
    render(<><HelpMenu onShowAround={vi.fn()} /><button>Elsewhere</button></>);
    const help = screen.getByRole("button", { name: "Help" });
    fireEvent.click(help);
    fireEvent.keyDown(screen.getByRole("link", { name: /How SpeakUp works/ }), { key: "Escape" });
    expect(help.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(help);
    fireEvent.click(help);
    fireEvent.pointerDown(screen.getByRole("button", { name: "Elsewhere" }));
    expect(help.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(help);
    fireEvent.blur(screen.getByRole("button", { name: /Show me around/ }), { relatedTarget: screen.getByRole("button", { name: "Elsewhere" }) });
    expect(help.getAttribute("aria-expanded")).toBe("false");
  });

  it("leaves out Show me around while the walkthrough cannot start", () => {
    render(<HelpMenu onShowAround={vi.fn()} canShowAround={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Help" }));
    expect(screen.queryByRole("button", { name: /Show me around/ })).toBeNull();
  });
});
