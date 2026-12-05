import { expect, test, type Page } from "@playwright/test";

const storageKey = "speakup-frontend-demo-v1";
const projectId = "coverage-project";
const completeId = "complete-no-review";
const processingId = "coverage-processing";
const failedId = "coverage-failed";

type Status = "COMPLETE" | "PROCESSING" | "FAILED" | "PURGE_PENDING";

function recording(recordingId: string, status: Status, createdAt: string, extra: Record<string, unknown> = {}) {
  return { project_id: projectId, recording_id: recordingId, status, created_at: createdAt, ...extra };
}

function baseState(recordings: unknown[], reviews: Record<string, unknown> = {}) {
  return {
    projects: [{ project_id: projectId, project_title: "Coverage project", description: "Test project", created_at: "2026-11-01T00:00:00.000Z" }],
    recordings,
    reviews,
  };
}

async function setState(page: Page, state: unknown) {
  await page.addInitScript(({ key, value }) => window.localStorage.setItem(key, JSON.stringify(value)), { key: storageKey, value: state });
}

async function cleanHome(page: Page) {
  await page.addInitScript((key) => window.localStorage.removeItem(key), storageKey);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Practice your next presentation" })).toBeVisible();
}

async function uploadHome(page: Page, title?: string) {
  await page.getByRole("button", { name: "+ New presentation" }).click();
  if (title) await page.getByPlaceholder("Defaults to today’s date").fill(title);
  await page.locator('input[type="file"]').setInputFiles({
    name: "browser-take.wav",
    mimeType: "audio/wav",
    buffer: Buffer.from("RIFF----WAVEfmt "),
  });
  await page.getByRole("button", { name: "Analyze demo recording" }).click();
}

test.describe("home and project route states", () => {
  test("persists a custom home title and uses a date fallback when omitted", async ({ page }) => {
    await page.goto("/");
    await page.evaluate((key) => window.localStorage.removeItem(key), storageKey);
    await page.reload();
    await expect(page.getByRole("heading", { name: "Practice your next presentation" })).toBeVisible();
    await uploadHome(page, "Custom rehearsal");
    await expect(page).toHaveURL(/\/recordings\/[^/]+\/analyzing$/);
    await page.getByRole("link", { name: "Return to presentation" }).click();
    await expect(page.getByRole("heading", { name: "Custom rehearsal" })).toBeVisible();
    await page.goto("/");
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole("heading", { name: "Custom rehearsal" })).toBeVisible();

    await page.getByRole("button", { name: "+ New presentation" }).click();
    await page.locator('input[type="file"]').setInputFiles({ name: "fallback.wav", mimeType: "audio/wav", buffer: Buffer.from("RIFF") });
    await page.getByRole("button", { name: "Analyze demo recording" }).click();
    await page.getByRole("link", { name: "Return to presentation" }).click();
    await expect(page.getByRole("heading", { name: /^Presentation [A-Z][a-z]{2} \d{1,2}$/ })).toBeVisible();
  });

  test("renders project ordering, chart data, status actions, and failed reason", async ({ page }) => {
    const metrics = { duration_seconds: 30, words_per_minute: 140, fillers_per_100_words: 1, pauses_per_speaking_minute: 4, rubric_scores: { speaking_rate: 4, filler_words: 4, pauses_inside_sentences: 4 } };
    await setState(page, baseState([
      recording("old-complete", "COMPLETE", "2026-11-01T01:00:00.000Z", { summary_metrics: metrics }),
      recording(processingId, "PROCESSING", "2026-11-01T02:00:00.000Z"),
      recording(failedId, "FAILED", "2026-11-01T03:00:00.000Z", { failure_reason: "Fixture processing error" }),
      recording("new-complete", "COMPLETE", "2026-11-01T04:00:00.000Z"),
    ]));
    await page.goto(`/projects/${projectId}`);
    await expect(page.getByRole("heading", { name: "Coverage project" })).toBeVisible();
    // One scored attempt: its values are summarised, and no one-point trend is drawn.
    await expect(page.getByRole("heading", { name: "Latest scored attempt" })).toBeVisible();
    await expect(page.getByText("Trends appear here after your next measured attempt.")).toBeVisible();
    await expect(page.getByText("Fixture processing error")).toBeVisible();
    await expect(page.getByRole("link", { name: "Review →" })).toHaveCount(2);
    await expect(page.getByRole("link", { name: "Status →" })).toHaveCount(1);
    const takes = page.locator("li").filter({ hasText: /Take 0[1-4]/ });
    await expect(takes.first()).toContainText("Take 04");
    await expect(takes.last()).toContainText("Take 01");
  });

  test("handles a missing new-attempt project", async ({ page }) => {
    await cleanHome(page);
    await page.goto("/projects/missing-project/new");
    await expect(page.getByText("Presentation not found.")).toBeVisible();
    await expect(page.getByRole("link", { name: "All presentations" })).toHaveAttribute("href", "/");
  });
});

test.describe("analyzing and results route states", () => {
  test("selects a listening goal and shows a completed recording without analysis", async ({ page }) => {
    await setState(page, baseState([recording(completeId, "COMPLETE", "2026-11-02T00:00:00.000Z")]));
    await page.goto(`/recordings/${completeId}/analyzing`);
    await expect(page.getByRole("heading", { name: "Demo processing complete" })).toBeVisible();
    await expect(page.getByText("This demo recording has no transcript or scores.")).toBeVisible();
    await page.getByRole("button", { name: "Clarity" }).click();
    await expect(page.getByText("Which sentence made your main point easiest to understand?")).toBeVisible();
    await page.getByRole("link", { name: "See results →" }).click();
    await expect(page.getByRole("heading", { name: "Your demo recording" })).toBeVisible();
    await expect(page.getByText("Analysis is not connected")).toBeVisible();
  });

  test("treats purge-pending recordings as unavailable", async ({ page }) => {
    await setState(page, baseState([recording("purged", "PURGE_PENDING", "2026-11-02T00:00:00.000Z")]));
    await page.goto("/recordings/purged/analyzing");
    await expect(page.getByText("Recording not found.", { exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "All presentations", exact: true })).toBeVisible();
    await expect(page.getByRole("region", { name: "Analysis stages" })).toHaveCount(0);
  });

  test("opens feedback moments and displays their next step", async ({ page }) => {
    const metrics = { duration_seconds: 12, words_per_minute: 130, fillers_per_100_words: 2, pauses_per_speaking_minute: 5, rubric_scores: { speaking_rate: 3, filler_words: 3, pauses_inside_sentences: 3 }, filler_occurrences: [], pauses: [], long_pauses: [] };
    const review = {
      recording_id: "review-with-moment",
      transcript: { text: "Hello world.", items: [{ type: "pronunciation", start_time: "0", end_time: "1", alternatives: [{ content: "Hello" }] }, { type: "punctuation", alternatives: [{ content: "." }] }] },
      analysis: metrics,
      feedback: { feedback: "Keep going.", moments: [{ id: "moment-1", start_seconds: 0, end_seconds: 1, text: "Opening", kind: "strength", observation: "Clear start", next_step: "Keep this energy." }] },
    };
    await setState(page, baseState([recording("review-with-moment", "COMPLETE", "2026-11-02T00:00:00.000Z")], { "review-with-moment": review }));
    await page.goto("/recordings/review-with-moment");
    await expect(page.getByRole("heading", { name: "Your results" })).toBeVisible();
    await page.getByRole("button", { name: /^00:00 · Strength/ }).click();
    const listen = page.getByRole("region", { name: "Listen back" });
    // Once in Moments to replay, and once in the detail opened from the timeline.
    await expect(listen.getByText("Clear start")).toHaveCount(2);
    await expect(listen.getByText("Keep this energy.")).toBeVisible();
  });
});

test.describe("responsive route smoke", () => {
  test("keeps the site header visible while scrolling", async ({ page }) => {
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 700 });
      await page.goto("/rubric");
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
      await expect(page.locator("header")).toBeInViewport();
      expect(await page.locator("header").evaluate((header) => header.getBoundingClientRect().top)).toBe(0);
    }
  });

  test("keeps the home controls usable on a narrow viewport", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await cleanHome(page);
    await expect(page.getByRole("switch", { name: "Dark mode" })).toBeVisible();
    await expect(page.getByRole("button", { name: "+ New presentation" })).toBeVisible();
    const horizontalOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    expect(horizontalOverflow).toBe(false);
  });

  test("opens Help above the page content and starts the walkthrough from it", async ({ page }) => {
    await cleanHome(page);
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await page.getByRole("button", { name: "Help" }).click();
      // A covered item fails Playwright's click check, which is the regression this guards.
      await expect(page.getByRole("link", { name: /How SpeakUp works/ })).toBeVisible();
      await page.getByRole("button", { name: /Show me around/ }).click();
      const guide = page.getByRole("region", { name: "Welcome from your guide" });
      await expect(guide).toBeVisible();
      await expect(guide.getByRole("heading", { name: "Hey! Ready to practice together?" })).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(guide).toHaveCount(0);
    }
  });

  test("shows one guide at a time, so the welcome never overlaps the perched dinosaur", async ({ page }) => {
    const sceneMascot = page.locator("[data-scene-mascot]");
    const guide = page.getByRole("region", { name: "Welcome from your guide" });
    for (const theme of ["light", "dark"]) {
      await page.addInitScript((value) => window.localStorage.setItem("speakup-theme", value), theme);
      // Desktop widths, where the perched dinosaur renders beside the copy (the screenshot was ~1940px).
      for (const width of [1280, 1940]) {
        await page.setViewportSize({ width, height: 1000 });
        await cleanHome(page);
        await expect(sceneMascot).toBeVisible();

        await page.getByRole("button", { name: "Help" }).click();
        await page.getByRole("button", { name: /Show me around/ }).click();
        await expect(guide).toBeVisible();
        await expect(sceneMascot).toHaveCount(0);
        await expect(guide.getByRole("heading", { name: "Hey! Ready to practice together?" })).toBeFocused();

        const startTour = guide.getByRole("button", { name: /Show me around/ });
        // Next first finishes revealing the words, then advances.
        for (let press = 0; press < 8 && !(await startTour.isVisible()); press += 1) {
          await guide.getByRole("button", { name: /Next/ }).click();
        }
        await startTour.click();
        // The walkthrough's coachmarks speak with their own portrait too.
        await expect(guide).toHaveCount(0);
        await expect(sceneMascot).toHaveCount(0);
        await page.keyboard.press("Escape");
        await expect(sceneMascot).toBeVisible();
      }
    }
  });

  test("respects reduced motion and keeps controls keyboard reachable", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await setState(page, baseState([recording(processingId, "PROCESSING", "2026-11-02T00:00:00.000Z")]));
    await page.goto(`/recordings/${processingId}/analyzing`);
    await expect(page.locator(".analyzing-dots")).toBeVisible();
    const dotsAnimation = await page.locator(".analyzing-dots span").first().evaluate((element) => getComputedStyle(element).animationName);
    expect(dotsAnimation).toBe("none");
    // Nothing on the page animates with reduced motion (the mascot is a still, framed portrait).
    const running = await page.evaluate(() => document.getAnimations().filter((animation) => animation.playState === "running").length);
    expect(running).toBe(0);

    await page.goto("/");
    await page.keyboard.press("Tab");
    await expect(page.getByRole("link", { name: "SpeakUp" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("link", { name: "PRACTICE", exact: true })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("link", { name: "MY PRESENTATIONS" })).toBeFocused();
  });
});

test("moves a local recording through Trash, restore and permanent confirmation", async ({ page }) => {
  await page.goto("/trash");
  await expect(page.getByText("Trash is empty.")).toBeVisible();
  await page.evaluate(({ key, value }) => localStorage.setItem(key, JSON.stringify(value)), { key: storageKey, value: baseState([recording("manage-local", "COMPLETE", "2026-11-02T00:00:00.000Z")]) });
  await page.goto("/projects/coverage-project");
  await page.getByRole("button", { name: "Actions for Take 01", exact: true }).click();
  await page.getByRole("menuitem", { name: "Move to Trash", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("link", { name: "Review →" })).toBeVisible();
  await page.getByRole("button", { name: "Actions for Take 01", exact: true }).click();
  await page.getByRole("menuitem", { name: "Move to Trash", exact: true }).click();
  await dialog.getByRole("button", { name: "Move to Trash", exact: true }).click();
  await expect(page.getByText("No attempts yet.", { exact: false })).toBeVisible();
  await page.goto("/trash");
  await page.reload();
  await expect(page.getByText("ID: manage-local", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Restore", exact: true }).click();
  await dialog.getByRole("button", { name: "Restore", exact: true }).click();
  await expect(page.getByText("Trash is empty.")).toBeVisible();
  await page.goto("/recordings/manage-local");
  await page.getByRole("button", { name: "Actions for Take 01", exact: true }).click();
  await page.getByRole("menuitem", { name: "Move to Trash", exact: true }).click();
  await dialog.getByRole("button", { name: "Move to Trash", exact: true }).click();
  await expect(page).toHaveURL(/\/projects\/coverage-project\?notice=recording-trashed$/);
  await expect(page.getByRole("status")).toHaveText("Recording moved to Trash");
  await page.goto("/trash");
  await page.getByRole("button", { name: "Delete permanently", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "Delete permanently" })).toBeDisabled();
  await dialog.getByRole("textbox").fill("manage-local");
  await dialog.getByRole("button", { name: "Delete permanently" }).click();
  await expect(page.getByText("Trash is empty.")).toBeVisible();
});

for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
  test(`keeps review prominent and actions keyboard accessible at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await setState(page, baseState([
      recording("menu-complete", "COMPLETE", "2026-11-01T01:00:00.000Z"),
      recording("menu-failed", "FAILED", "2026-11-01T02:00:00.000Z", { failure_reason: "Fixture failure" }),
      recording("menu-complete-2", "COMPLETE", "2026-11-01T03:00:00.000Z"),
    ]));
    await page.goto(`/projects/${projectId}`);
    await expect(page.getByRole("link", { name: "Review →" })).toHaveCount(2);
    const actions = page.getByRole("button", { name: /^Actions for Take/ });
    await expect(actions).toHaveCount(3);
    const edges = await actions.evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().right));
    expect(Math.max(...edges) - Math.min(...edges)).toBeLessThan(1);
    const failed = page.locator("li").filter({ hasText: "Fixture failure" });
    await expect(failed.getByRole("link", { name: "Review →" })).toHaveCount(0);
    const trigger = failed.getByRole("button", { name: "Actions for Take 02" });
    await trigger.focus();
    await page.keyboard.press("Enter");
    const item = page.getByRole("menuitem", { name: "Move to Trash" });
    await expect(item).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
    await expect(item).toHaveCount(0);
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
    await expect(dialog).toHaveCount(0);
    await page.keyboard.press("Enter");
    await page.keyboard.press("Tab");
    await expect(item).toHaveCount(0);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: `/tmp/speakup-attempts-${viewport.width}.png`, fullPage: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    await page.getByRole("link", { name: "Review →" }).first().click();
    await expect(page.getByRole("heading", { name: "Your demo recording" })).toBeVisible();
    const headerMenu = page.getByRole("button", { name: "Actions for Take 03" });
    const heading = await page.getByRole("heading", { name: "Your demo recording" }).boundingBox();
    const menu = await headerMenu.boundingBox();
    expect(Math.abs(menu!.y - heading!.y)).toBeLessThan(2);
    await expect(page.getByRole("link", { name: "New attempt →" }).first()).toBeVisible();
    await page.screenshot({ path: `/tmp/speakup-review-${viewport.width}.png`, fullPage: true });
    await page.getByRole("link", { name: "New attempt →" }).first().click();
    await expect(page.getByText("For scores, aim to speak for 90–110 seconds. Shorter recordings still get a transcript and measurements.")).toBeVisible();
  });
}
