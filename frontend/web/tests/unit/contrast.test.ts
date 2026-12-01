import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Reads the colour tokens straight from globals.css, so this check cannot drift from them.
const css = readFileSync(join(process.cwd(), "app/globals.css"), "utf8");

function block(selector: string) {
  const start = css.indexOf(`${selector} {`);
  return css.slice(start, css.indexOf("\n}", start));
}

function tokens(source: string) {
  const found: Record<string, string> = {};
  for (const [, name, value] of source.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6})\b/gi)) found[name] = value;
  return found;
}

const fixed = tokens(block("@theme inline"));
const light = { ...fixed, ...tokens(block(":root")) };
const dark = { ...fixed, ...tokens(block(':root[data-theme="dark"]')) };

function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map((index) => {
    const channel = parseInt(hex.slice(index, index + 2), 16) / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function ratio(foreground: string, background: string) {
  const [high, low] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (high + 0.05) / (low + 0.05);
}

// Text colours on the surfaces they are used on, in each theme.
const themed: Array<[string, string]> = [
  ["surface-ink", "background"], ["surface-ink", "surface-card"], ["surface-ink", "surface-pale"],
  ["surface-muted", "background"], ["surface-muted", "surface-card"],
  ["surface-teal", "background"], ["surface-teal", "surface-card"], ["surface-teal", "surface-pale"],
  ["surface-rust", "background"], ["surface-rust", "surface-card"],
  ["surface-violet", "surface-card"],
];

// Panels that are navy in both themes, and text on amber buttons and the guide's tab.
const constant: Array<[string, string]> = [
  ["color-cream", "color-night"], ["color-cream", "color-night-soft"], ["color-amber", "color-night"],
  ["color-mint", "color-night"], ["color-mint", "color-night-soft"], ["color-rose", "color-night"],
  ["color-violet-soft", "color-night"], ["color-night", "color-amber"], ["color-cream", "color-mauve"],
];

describe("colour contrast", () => {
  for (const [theme, palette] of [["light", light], ["dark", dark]] as const) {
    it.each(themed)(`${theme}: %s on %s is at least 4.5:1`, (text, surface) => {
      expect(palette[text], text).toBeDefined();
      expect(palette[surface], surface).toBeDefined();
      expect(ratio(palette[text], palette[surface])).toBeGreaterThanOrEqual(4.5);
    });
  }

  it.each(constant)("%s on %s is at least 4.5:1", (text, surface) => {
    expect(fixed[text], text).toBeDefined();
    expect(fixed[surface], surface).toBeDefined();
    expect(ratio(fixed[text], fixed[surface])).toBeGreaterThanOrEqual(4.5);
  });
});
