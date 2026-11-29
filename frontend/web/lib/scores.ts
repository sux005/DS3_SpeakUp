// Measurements and rubric scores are separate. A recording can be measured but
// unscored (for example with less than the minimum speech), and then its
// rubric_scores are null. A missing score is never shown or counted as 0.

import type { MetricKey } from "@/lib/rubric";
import type { SummaryMetrics } from "@/lib/types";

/** The rubric score for one metric, or null when the analysis gave none. */
export function rubricScore(metrics: Pick<SummaryMetrics, "rubric_scores">, key: MetricKey): number | null {
  const score = metrics.rubric_scores?.[key];
  return typeof score === "number" && Number.isFinite(score) ? score : null;
}

/** Whether the analysis gave at least one rubric score, not just measurements. */
export function hasRubricScores(metrics?: Pick<SummaryMetrics, "rubric_scores"> | null): boolean {
  if (!metrics) return false;
  return (["speaking_rate", "filler_words", "pauses_inside_sentences"] as const).some((key) => rubricScore(metrics, key) !== null);
}
