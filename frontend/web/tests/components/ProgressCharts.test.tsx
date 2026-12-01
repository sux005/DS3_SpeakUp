import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ProgressCharts } from "@/components/ProgressCharts";
import type { SummaryMetrics, Take } from "@/lib/types";
import { summaryMetrics } from "../fixtures";

const take = (id: string, score?: number): Take => ({
  project_id: "p1",
  recording_id: id,
  created_at: "2025-01-01T00:00:00.000Z",
  status: "COMPLETE",
  take: Number(id.replace(/\D/g, "")) || 1,
  ...(score === undefined ? {} : {
    summary_metrics: summaryMetrics({
      duration_seconds: 60,
      words_per_minute: score,
      fillers_per_100_words: 1,
      pauses_per_speaking_minute: 4,
      rubric_scores: { speaking_rate: 3, filler_words: 4, pauses_inside_sentences: 3 },
    }),
  }),
});

// Measured but unscored: under the minimum speech, so every score is null.
const unscored = (id: string, wpm: number, scores: Record<string, null | undefined> = { speaking_rate: null, filler_words: null, pauses_inside_sentences: null }): Take => ({
  ...take(id),
  summary_metrics: summaryMetrics({
    rubric_status: "insufficient_speech", duration_seconds: 40, words_per_minute: wpm,
    fillers_per_100_words: 2.5, pauses_per_speaking_minute: 7,
    rubric_scores: scores as unknown as SummaryMetrics["rubric_scores"],
  }),
});

describe("ProgressCharts", () => {
  it("keeps an unscored attempt's measurements but does not call it scored or show 0", () => {
    render(<ProgressCharts takes={[unscored("take1", 128)]} />);
    expect(screen.getByRole("heading", { name: "Latest attempt, not scored" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Latest scored attempt" })).toBeNull();
    expect(screen.getByText("128")).toBeTruthy();
    expect(screen.getByText("2.5")).toBeTruthy();
    expect(screen.getAllByText("Not scored")).toHaveLength(3);
    expect(document.body.textContent).not.toMatch(/Score \d of 4/);
  });

  it("shows speaking time, the duration the 60 s minimum counts, not the first-to-last-word span", () => {
    // The fixture's span (duration_seconds) is 60 s and its speaking time 9 s.
    render(<ProgressCharts takes={[take("take1", 140)]} />);
    expect(screen.getByText(/· 00:09 speaking time$/)).toBeTruthy();
    expect(screen.queryByText(/01:00/)).toBeNull();
  });

  it("does not contradict the 60 s minimum for a take that was too short to score", () => {
    // Presentation Nov 28: 63.56 s from first to last word, 49.24 s of speaking time, not scored.
    const take = unscored("take1", 128);
    take.summary_metrics = { ...take.summary_metrics!, duration_seconds: 63.56, speaking_duration_seconds: 49.24 };
    render(<ProgressCharts takes={[take]} />);
    expect(screen.getByText(/· 00:49 speaking time$/)).toBeTruthy();
    expect(screen.queryByText(/01:03/)).toBeNull();
    expect(screen.getAllByText("Not scored")).toHaveLength(3);
  });

  it("says the only measured attempt wasn't scored in the short note", () => {
    render(<ProgressCharts takes={[unscored("take1", 128)]} single="note" />);
    expect(screen.getByText(/only measured attempt so far, and it wasn’t scored/)).toBeTruthy();
    expect(screen.queryByText(/only scored attempt/)).toBeNull();
  });

  it("labels an unscored attempt in a trend as not scored, including a missing score key", () => {
    render(<ProgressCharts takes={[take("take1", 140), unscored("take2", 150, {})]} />);
    expect(screen.getAllByText("Not scored")).toHaveLength(3);
    expect(document.body.textContent).not.toContain("undefined");
    expect(document.body.textContent).not.toContain("Score 0 of 4");
    expect(screen.getByText(/Take 02 · 150/)).toBeTruthy();
  });

  it("renders nothing when there are no scored takes", () => {
    const { container } = render(<ProgressCharts takes={[take("take1"), take("take2")]} />);
    expect(container.firstChild).toBeNull();
  });

  it("draws a trend per metric once two attempts are scored, skipping unscored ones", () => {
    render(<ProgressCharts takes={[take("take1", 120), take("take2"), take("take3", 145)]} />);
    expect(screen.getByRole("heading", { name: "Your practice, over time." })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Speaking rate" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Fillers" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Pauses inside sentences" })).toBeTruthy();
    expect(screen.getByText("Target range: 135–155 WPM")).toBeTruthy();
    expect(screen.getByText("Score 4: fewer than 2 per 100 words")).toBeTruthy();
    expect(screen.getByText("Score 4: fewer than 9 per speaking-minute")).toBeTruthy();
    expect(screen.getByText(/Take 01 · 120/)).toBeTruthy();
    expect(screen.getByText(/Take 03 · 145/)).toBeTruthy();
    expect(screen.queryByText(/Take 02/)).toBeNull();
    // Each take in a trend carries its rubric score, as the single-attempt view does.
    expect(screen.getAllByText("Score 3 of 4")).toHaveLength(4);
    expect(screen.getAllByText("Score 4 of 4")).toHaveLength(2);
    expect(document.querySelectorAll("svg")).toHaveLength(3);
    expect(document.querySelectorAll("circle")).toHaveLength(6);
    expect(document.body.textContent).not.toContain("NaN");
  });

  it("calls two measured attempts a change, not a trend, and gives each measure's change", () => {
    render(<ProgressCharts takes={[take("take1", 120), take("take2"), take("take3", 145)]} />);
    expect(screen.getByText(/this shows the change between them, not yet a trend/)).toBeTruthy();
    expect(screen.getByText("+25 WPM")).toBeTruthy();
    expect(screen.getAllByText(/Change from Take 01:/)).toHaveLength(3);
  });

  it("drops the two-attempt note once there are three measured attempts", () => {
    render(<ProgressCharts takes={[take("take1", 120), take("take2", 130), take("take3", 145)]} />);
    expect(screen.queryByText(/not yet a trend/)).toBeNull();
    expect(screen.queryByText(/Change from/)).toBeNull();
  });

  it("summarises a single scored attempt instead of drawing a one-point trend", () => {
    render(<ProgressCharts takes={[take("take4", 140)]} />);
    expect(screen.getByRole("heading", { name: "Latest scored attempt" })).toBeTruthy();
    expect(document.querySelectorAll("svg")).toHaveLength(0);
    expect(screen.getByText("140")).toBeTruthy();
    expect(screen.getAllByText("Score 3 of 4")).toHaveLength(2);
    expect(screen.getByText("Score 4 of 4")).toBeTruthy();
    expect(screen.getByText(/Target: 135–155 WPM/)).toBeTruthy();
    expect(screen.getByText(/Target: fewer than 2/)).toBeTruthy();
    expect(screen.getByRole("img", { name: "140 WPM. Target: 135–155 WPM." })).toBeTruthy();
    expect(screen.getByText("Trends appear here after your next measured attempt.")).toBeTruthy();
    expect(document.body.textContent).not.toContain("NaN");
  });

  it("states the distance from target by subtraction, and trusts the score for on-target", () => {
    const metrics = (wpm: number, fillers: number, scores: [number | null, number | null, number | null]): Take => ({
      ...take("take1", wpm),
      summary_metrics: summaryMetrics({
        duration_seconds: 60, words_per_minute: wpm, fillers_per_100_words: fillers, pauses_per_speaking_minute: 20,
        rubric_scores: { speaking_rate: scores[0], filler_words: scores[1], pauses_inside_sentences: scores[2] },
      }),
    });
    const { unmount } = render(<ProgressCharts takes={[metrics(134.08, 11.64, [3, 0, null])]} />);
    expect(screen.getByText("0.92 below the target range")).toBeTruthy();
    expect(screen.getByText("9.64 above the target")).toBeTruthy();
    expect(screen.getByText("Not scored")).toBeTruthy();
    expect(screen.getByText("11 above the target")).toBeTruthy();
    unmount();

    render(<ProgressCharts takes={[metrics(160, 1, [3, 4, 0])]} />);
    expect(screen.getByText("5 above the target")).toBeTruthy();
    expect(screen.getByText("In the target range")).toBeTruthy();
    unmount();

    // On the boundary without a score of 4: no claim either way.
    render(<ProgressCharts takes={[metrics(155, 2, [3, 3, 0])]} />);
    expect(screen.getAllByText("At the edge of the target range")).toHaveLength(2);
  });

  it("shows only an explanation where the values are already on the page", () => {
    render(<ProgressCharts takes={[take("take4", 140)]} single="note" />);
    expect(screen.getByText("This is the only scored attempt so far. Record another one to compare them here.")).toBeTruthy();
    expect(screen.queryByText("140")).toBeNull();
  });
});
