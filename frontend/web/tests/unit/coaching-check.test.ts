import { describe, expect, it } from "vitest";
import { coachingProblems, trustedCoaching, trustedOverview } from "@/lib/coaching-check";
import type { SummaryMetrics } from "@/lib/types";

// Measurements and model sentences copied from saved dev-stack feedback.
const qa = {
  words_per_minute: 133.66, fillers_per_100_words: 11.68, pauses_per_speaking_minute: 10.84,
  filler_count: 32, pauses_inside_sentences: 19,
  rubric_scores: { speaking_rate: 3, filler_words: 0, pauses_inside_sentences: 3 },
} as unknown as SummaryMetrics;
const bobaTake2 = {
  words_per_minute: 167.23, fillers_per_100_words: 1.81, pauses_per_speaking_minute: 10.46,
  filler_count: 4, pauses_inside_sentences: 12,
  rubric_scores: { speaking_rate: 3, filler_words: 4, pauses_inside_sentences: 3 },
} as unknown as SummaryMetrics;
const bobaTake1 = {
  words_per_minute: 175.85, fillers_per_100_words: 0.98, pauses_per_speaking_minute: 2.66,
  filler_count: 3, pauses_inside_sentences: 4,
  rubric_scores: { speaking_rate: 2, filler_words: 4, pauses_inside_sentences: 4 },
} as unknown as SummaryMetrics;
const warmUp = {
  words_per_minute: 180.29, fillers_per_100_words: 0.95, pauses_per_speaking_minute: 6.76,
  filler_count: 2, pauses_inside_sentences: 7,
  rubric_scores: { speaking_rate: 2, filler_words: 4, pauses_inside_sentences: 4 },
} as unknown as SummaryMetrics;

describe("coaching checked against the measurements", () => {
  it("rejects a score the analysis did not give", () => {
    expect(coachingProblems("filler_words", qa, "Fillers per 100 words: 11.68, giving a filler_words score of 3 (2.0‑3.5).")).toContain("score");
  });

  it("rejects a pause count presented as the per-minute band", () => {
    expect(coachingProblems("pauses_inside_sentences", qa, "Pauses inside sentences: 19.0, yielding a pauses_inside_sentences score of 3 (9‑12).")).toContain("value not cited");
  });

  it("rejects the slow score-3 band for a fast pace", () => {
    expect(coachingProblems("speaking_rate", bobaTake2, "Words per minute: 167.23, speaking_rate score: 3.0 (within the 120‑135 WPM band).")).toContain("band");
  });

  it("rejects a per-minute band given in seconds", () => {
    expect(coachingProblems("pauses_inside_sentences", bobaTake2, "Pauses inside sentences: 12, pauses_per_speaking_minute: 10.46, pauses_inside_sentences score: 3.0 (within the 9‑12 s band).")).toContain("unit");
  });

  it("rejects advice to speed up when the pace is already too fast, and to keep a pace that is off target", () => {
    expect(coachingProblems("speaking_rate", bobaTake1, "Words per minute: 175.85 (score 2). The speaking rate is moderate; a slight increase would move into a higher band.")).toContain("direction");
    expect(coachingProblems("speaking_rate", bobaTake2, "Maintain this pace; monitor for any sudden speed changes during practice.")).toContain("direction");
  });

  it("rejects calling a score-4 filler or pause rate high", () => {
    // 1.81 and 0.95 per 100 words are below the threshold of 2; that is why they score 4.
    expect(coachingProblems("filler_words", bobaTake2, "Filler count: 4, fillers_per_100_words: 1.81, filler_words score: 4.0 (above the 2.0 threshold).")).toContain("direction");
    expect(coachingProblems("filler_words", warmUp, "Only two filler tokens were detected, yet the filler rate per 100 words is 0.95, which is above the acceptable threshold (score 4).")).toContain("direction");
    expect(coachingProblems("pauses_inside_sentences", warmUp, "Seven pauses inside sentences (score 4) and 6.76 pauses per speaking minute indicate frequent hesitation within sentences.")).toContain("direction");
    expect(coachingProblems("speaking_rate", warmUp, "Words per minute is 180.29, placing the speaker in the middle rubric band (score 2). The pace is steady but could be more engaging with slightly faster delivery.")).toContain("direction");
  });

  it("accepts coaching that matches the measurements", () => {
    expect(coachingProblems("speaking_rate", qa, "Words per minute: 133.66, which falls in the speaking_rate score band 3 (120‑135 WPM).")).toEqual([]);
    expect(coachingProblems("speaking_rate", qa, "Aim to increase speed slightly to 140‑150 WPM to reach score band 4 while maintaining clarity.")).toEqual([]);
    expect(coachingProblems("filler_words", bobaTake1, "Fillers per 100 words: 0.98 (score 4). Filler usage is minimal and well‑controlled.")).toEqual([]);
    expect(coachingProblems("pauses_inside_sentences", bobaTake1, "Pauses inside sentences: 4.0 (score 4). Pause frequency is excellent and supports listener comprehension.")).toEqual([]);
  });

  it("keeps a category only when both its observation and next step pass", () => {
    const pace = { observation: "Words per minute: 167.23, speaking_rate score: 3.0 (within the 120‑135 WPM band).", next_step: "Maintain this pace." };
    expect(trustedCoaching("speaking_rate", bobaTake2, pace)).toBeUndefined();
    const fine = { observation: "Words per minute: 133.66, which falls in the speaking_rate score band 3 (120‑135 WPM).", next_step: "Aim to increase speed slightly to 140‑150 WPM." };
    expect(trustedCoaching("speaking_rate", qa, fine)).toBe(fine);
  });

  it("drops only the overview sentences that contradict the measurements", () => {
    expect(trustedOverview(bobaTake1, "James delivers a concise introduction. His pacing is solid, with minimal pauses inside sentences, and filler usage is low. To enhance clarity, he should streamline sentences, reduce repetition, and slightly increase speaking speed."))
      .toBe("James delivers a concise introduction. His pacing is solid, with minimal pauses inside sentences, and filler usage is low.");
    expect(trustedOverview(bobaTake2, "James delivered a 79‑second talk. The content was clear but contained frequent fillers, watch words, and internal pauses that slightly detracted from the flow. The speaking rate is within an acceptable range."))
      .toBe("James delivered a 79‑second talk. The speaking rate is within an acceptable range.");
    const qaOverview = "The speaker delivered a 2‑minute presentation with a solid message and clear structure, but the use of fillers and pauses inside sentences was higher than ideal. The speaking rate is within an acceptable range, yet there is room for slight acceleration to reach a higher band.";
    expect(trustedOverview(qa, qaOverview)).toBe(qaOverview);
    expect(trustedOverview(warmUp, "The speaker delivers a clear, opinion‑driven review of a bubble shop, but the talk is punctuated by frequent filler words, repeated phrasing, and several pauses inside sentences. The speaking rate is moderate (180 WPM) and falls into the middle band of the rubric, while filler usage and intra‑sentence pauses are high and need tightening."))
      .toBe("");
  });

  it("leaves an overview with nothing to remove exactly as written, line breaks included", () => {
    const markdown = "**Overview**\n\nClear opening.\n\n- Keep the pace steady.";
    expect(trustedOverview(qa, markdown)).toBe(markdown);
  });
});
