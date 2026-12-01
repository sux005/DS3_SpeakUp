import { describe, expect, it } from "vitest";
import { hasRubricScores, rubricScore } from "@/lib/scores";
import type { SummaryMetrics } from "@/lib/types";

const scores = (rubric_scores: Record<string, unknown>) => ({ rubric_scores }) as unknown as SummaryMetrics;

describe("rubric scores kept apart from measurements", () => {
  it("returns a real score, including 0, and null for anything missing", () => {
    expect(rubricScore(scores({ filler_words: 0 }), "filler_words")).toBe(0);
    expect(rubricScore(scores({ speaking_rate: 3 }), "speaking_rate")).toBe(3);
    expect(rubricScore(scores({ speaking_rate: null }), "speaking_rate")).toBeNull();
    expect(rubricScore(scores({}), "speaking_rate")).toBeNull();
    expect(rubricScore(scores({ speaking_rate: Number.NaN }), "speaking_rate")).toBeNull();
  });

  it("counts an attempt as scored only when at least one score exists", () => {
    expect(hasRubricScores(undefined)).toBe(false);
    expect(hasRubricScores(scores({ speaking_rate: null, filler_words: null, pauses_inside_sentences: null }))).toBe(false);
    expect(hasRubricScores(scores({}))).toBe(false);
    expect(hasRubricScores(scores({ speaking_rate: null, filler_words: 0, pauses_inside_sentences: null }))).toBe(true);
  });
});
