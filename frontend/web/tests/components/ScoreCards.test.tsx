import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ScoreCards } from "@/components/ScoreCards";
import { rubric } from "@/lib/rubric";
import type { AnalysisMetrics } from "@/lib/types";
import demoAnalysis from "@/data/demo/analysis.json";

const demo = demoAnalysis.data.metrics as AnalysisMetrics;
const card = (title: string) => screen.getByRole("article", { name: title });

describe("ScoreCards", () => {
  it("shows the measured value, unit, score, target and distance from target for each metric", () => {
    render(<ScoreCards metrics={demo} />);
    expect(screen.getAllByRole("article")).toHaveLength(3);
    const rate = card("Speaking rate");
    expect(within(rate).getByText("134.08")).toBeTruthy();
    expect(within(rate).getByText("WPM")).toBeTruthy();
    expect(within(rate).getByRole("img", { name: "Score 3 out of 4" })).toBeTruthy();
    expect(within(rate).getByText("Target:").parentElement!.textContent).toBe("Target: 135–155 WPM");
    expect(within(rate).getByText("Measured")).toBeTruthy();
    expect(within(rate).getByText("0.92 below the target range.")).toBeTruthy();
    const fillers = card("Filler words");
    expect(within(fillers).getByRole("img", { name: "Score 0 out of 4" })).toBeTruthy();
    expect(within(fillers).getByText("Target:").parentElement!.textContent).toBe("Target: fewer than 2");
    expect(within(fillers).getByText("9.64 above the target.")).toBeTruthy();
  });

  it("shows measured lines instead of coaching that contradicts the measured score or band", () => {
    // The demo metrics score fillers 0 at 11.64 per 100 words, like the saved QA feedback.
    render(<ScoreCards metrics={demo} categories={{
      fillers: { observation: "Fillers per 100 words: 11.64, giving a filler_words score of 3 (2.0‑3.5).", next_step: "Pause instead of saying um." },
      pace: { observation: "Words per minute: 134.08, which falls in the speaking_rate score band 3 (120‑135 WPM).", next_step: "Aim to increase speed slightly to 140‑150 WPM." },
    }} />);
    const fillers = card("Filler words");
    expect(within(fillers).queryByText(/score of 3/)).toBeNull();
    expect(within(fillers).getByText("Measured")).toBeTruthy();
    expect(within(fillers).getByText("9.64 above the target.")).toBeTruthy();
    const rate = card("Speaking rate");
    expect(within(rate).getByText("Coaching")).toBeTruthy();
    expect(within(rate).getByText(/falls in the speaking_rate score band 3/)).toBeTruthy();
  });

  it("keeps scored fillers apart from watch-list words, and inside pauses apart from natural ones", () => {
    render(<ScoreCards metrics={demo} />);
    expect(within(card("Filler words")).getByText("32 scored fillers: um ×11, uh ×21")).toBeTruthy();
    expect(within(card("Filler words")).getByText("Watch list, not scored: “so” ×6")).toBeTruthy();
    const pauses = card("Pauses inside sentences");
    expect(within(pauses).getByText("19 pauses inside sentences (scored)")).toBeTruthy();
    expect(within(pauses).getByText("10 natural pauses between sentences (not scored)")).toBeTruthy();
  });

  it("uses coaching for a metric when the backend sent it", () => {
    render(<ScoreCards metrics={demo} categories={{ fillers: { observation: "Fillers cluster at sentence starts.", next_step: "Breathe before starting." } }} />);
    const fillers = card("Filler words");
    expect(within(fillers).getByText("Coaching")).toBeTruthy();
    expect(within(fillers).getByText("Fillers cluster at sentence starts.")).toBeTruthy();
    expect(within(fillers).getByText(/Breathe before starting/)).toBeTruthy();
    expect(within(fillers).queryByText("Measured")).toBeNull();
    expect(within(fillers).queryByText(/Rubric tip/)).toBeNull();
    expect(within(card("Speaking rate")).getByText("Measured")).toBeTruthy();
  });

  it("explains an unscored metric instead of showing a tip", () => {
    render(<ScoreCards metrics={{ ...demo, rubric_scores: { ...demo.rubric_scores, speaking_rate: null } }} />);
    const rate = card("Speaking rate");
    expect(within(rate).getByRole("img", { name: "Not scored" })).toBeTruthy();
    expect(within(rate).getByText(/Record at least 60 seconds/)).toBeTruthy();
  });

  it("omits count lines the analysis doesn't include", () => {
    const bare: AnalysisMetrics = { ...demo };
    for (const key of ["filler_count", "filler_words", "watch_words", "pauses_inside_sentences", "pauses_between_sentences"] as const) delete bare[key];
    render(<ScoreCards metrics={bare} />);
    expect(screen.queryByText(/scored fillers/)).toBeNull();
    expect(screen.queryByText(/natural pauses between sentences/)).toBeNull();
  });

  it("opens the definition, the rubric tip and the full rubric on request", () => {
    render(<ScoreCards metrics={demo} />);
    const rate = card("Speaking rate");
    const toggle = within(rate).getByRole("button", { name: /About this score/ });
    const panel = document.getElementById(toggle.getAttribute("aria-controls")!)!;
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(panel.hasAttribute("inert")).toBe(true);
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(panel.hasAttribute("inert")).toBe(false);
    expect(within(panel).getByText(rubric[0].measures)).toBeTruthy();
    expect(within(panel).getByText("Rubric tip for a score of 3")).toBeTruthy();
    expect(within(panel).getByText(rubric[0].tips[3])).toBeTruthy();
    const current = within(panel).getAllByRole("row").filter((row) => row.getAttribute("aria-current") === "true");
    expect(current).toHaveLength(1);
    expect(current[0].textContent).toContain("120–135 or 155–170 WPM");
  });
});
