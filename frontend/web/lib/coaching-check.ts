// Coaching text is written by a language model, which restates scores and score
// bands in its own words and sometimes gets them wrong: a score the analysis did
// not give, the slow score-3 band for a fast pace, a pause count quoted as the
// per-minute rate, or advice to speed up an already fast talk. The measured
// values and rubric scores are authoritative, so coaching that contradicts them
// is not shown. This applies to feedback already saved as well as new feedback.

import type { MetricKey } from "@/lib/rubric";
import { rubricScore } from "@/lib/scores";
import { metricDisplay } from "@/lib/targets";
import type { FeedbackCategory, SummaryMetrics } from "@/lib/types";

export type CoachingProblem = "score" | "band" | "unit" | "value not cited" | "direction";

const SCORE_CLAIM = /\bscore(?:\s+band)?\s*(?:of|is|was|=|:)?\s*(\d+(?:\.\d+)?)/gi;
const RANGE_CLAIM = /(\d+(?:\.\d+)?)\s*(?:[-‐-―−]|to)\s*(\d+(?:\.\d+)?)(\s*(?:s|secs?|seconds)\b)?/gi;
const NUMBER = /\d+(?:\.\d+)?/g;
// "to reach score band 4", "increase to 140–150 WPM": a goal, not a claim about this talk.
const GOAL_BEFORE = /(?:\b(?:reach|reaching|toward|towards|aim|aiming|target)\b[^.]{0,20}|\bto\s+(?:about\s+|around\s+)?)$/i;
const SPEED_UP = /\b(?:increase|speed up|faster|quicken|accelerat\w*|pick up the pace)\b/i;
const SLOW_DOWN = /\b(?:slow down|slower|decrease|reduce (?:your |the )?(?:speed|pace|rate))\b/i;
const KEEP_PACE = /\b(?:maintain|keep)\s+(?:this|your|the current|current|the same)\s+(?:pace|speed|rate)\b/i;
// For fillers and pauses, lower is better and a score of 4 means under the threshold.
const OVER_LIMIT = /\b(?:above|exceeds?|over|higher than)\s+(?:the\s+)?(?:acceptable\s+|[\d.]+\s+)?(?:threshold|target|limit)\b/i;
const TOO_MANY = /\b(?:frequent|excessive|too many)\b/i;

const [targetLow, targetHigh] = metricDisplay("speaking_rate").band;

function isGoal(text: string, index: number) {
  return GOAL_BEFORE.test(text.slice(Math.max(0, index - 30), index));
}

function paceDirectionWrong(wordsPerMinute: number, text: string) {
  return (wordsPerMinute > targetHigh && SPEED_UP.test(text)) || (wordsPerMinute < targetLow && SLOW_DOWN.test(text));
}

/** Why a coaching sentence for one scored metric contradicts its measurement, if it does. */
export function coachingProblems(key: MetricKey, metrics: SummaryMetrics, text: string): CoachingProblem[] {
  const problems = new Set<CoachingProblem>();
  const value = metricDisplay(key).value(metrics);
  const score = rubricScore(metrics, key);

  for (const match of text.matchAll(SCORE_CLAIM)) {
    if (isGoal(text, match.index)) continue;
    if (score === null || Number(match[1]) !== score) problems.add("score");
  }

  let quotesBand = false;
  for (const match of text.matchAll(RANGE_CLAIM)) {
    if (isGoal(text, match.index)) continue;
    quotesBand = true;
    const [low, high] = [Number(match[1]), Number(match[2])].sort((a, b) => a - b);
    if (value < low || value > high) problems.add("band");
    // Pauses are scored per speaking-minute; a band in seconds is the wrong measure.
    if (key === "pauses_inside_sentences" && match[3]) problems.add("unit");
  }
  // A band quoted without the scored value usually belongs to another number,
  // such as the pause count beside the per-minute band.
  if (quotesBand && ![...text.matchAll(NUMBER)].some(([number]) => Math.abs(Number(number) - value) < 0.5)) {
    problems.add("value not cited");
  }

  if (key === "speaking_rate") {
    if (paceDirectionWrong(value, text)) problems.add("direction");
    if (score !== 4 && KEEP_PACE.test(text)) problems.add("direction");
  } else if (score === 4 && (OVER_LIMIT.test(text) || TOO_MANY.test(text))) {
    problems.add("direction");
  }
  return [...problems];
}

/** The category's coaching, or undefined when its observation or next step contradicts the measurement. */
export function trustedCoaching(key: MetricKey, metrics: SummaryMetrics, coaching?: FeedbackCategory) {
  if (!coaching) return undefined;
  const problems = [...coachingProblems(key, metrics, coaching.observation), ...coachingProblems(key, metrics, coaching.next_step)];
  return problems.length ? undefined : coaching;
}

const MANY_FILLERS = /\b(?:frequent|many|heavy|excessive|high|higher)\b[^.]*\bfillers?\b|\bfillers?\b[^.]*\b(?:frequent|excessive|high|higher than)\b/i;
const MANY_PAUSES = /\b(?:frequent|many|several|excessive|high)\b[^.]*\bpauses\b|\bpauses\b[^.]*\b(?:frequent|excessive|high)\b/i;
const FEW_FILLERS = /\b(?:minimal|low|few|rare)\b[^.]*\bfillers?\b|\bfillers?\b[^.]*\b(?:minimal|low|well.controlled)\b/i;
const ABOUT_PACE = /\b(?:speed|pace|pacing|rate|wpm|speaking speed)\b/i;

/** The overview without the sentences that contradict the measured pace, filler or pause score. */
export function trustedOverview(metrics: SummaryMetrics, overview: string) {
  const fillerScore = rubricScore(metrics, "filler_words");
  const pauseScore = rubricScore(metrics, "pauses_inside_sentences");
  // Each sentence keeps the spacing after it, so Markdown line breaks survive.
  const sentences = overview.match(/[^.!?]+(?:[.!?]+|$)\s*/g) ?? [overview];
  const kept = sentences.filter((sentence) => {
    if (ABOUT_PACE.test(sentence) && paceDirectionWrong(metrics.words_per_minute, sentence)) return false;
    if (fillerScore === 4 && MANY_FILLERS.test(sentence)) return false;
    if (fillerScore !== null && fillerScore <= 1 && FEW_FILLERS.test(sentence)) return false;
    if (pauseScore === 4 && MANY_PAUSES.test(sentence)) return false;
    return true;
  });
  return kept.length === sentences.length ? overview : kept.join("").trimEnd();
}
