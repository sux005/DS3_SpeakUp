# SpeakUp frontend

This Next.js frontend supports two modes. Without `NEXT_PUBLIC_SPEAKUP_API_URL`, it runs a local fixture-backed preview. With that variable set and `SPEAKUP_DEV_GUEST_MODE=1`, it connects the local development server to the existing AWS audio-analysis workflow through a server-only guest bridge.

## Run locally

Use Node.js 20.9 or newer. From `frontend/web`:

```bash
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). Run `npm run lint` and `npm run build` to check the app.

### Connect to the backend

Set `NEXT_PUBLIC_SPEAKUP_API_URL=/api/speakup`, `SPEAKUP_DEV_GUEST_MODE=1`, and `AWS_PROFILE=speakup` for local development. The server bridge invokes `speakup-dev-api` with an owner-scoped guest session; browser code receives no AWS credentials or JWT. The bridge refuses requests in production. The AWS CLI and an active profile session are required on the development machine.

```bash
AWS_PROFILE=speakup SPEAKUP_DEV_GUEST_MODE=1 NEXT_PUBLIC_SPEAKUP_API_URL=/api/speakup npm run dev
```

The browser creates projects, reserves an upload, sends the original file to the signed S3 URL, polls the recording, then loads the transcript, analysis metrics, optional coaching, and a signed playback URL. The backend performs noise cancellation, transcription, scoring, and optional Bedrock generation. Set the stack parameter `EnableBedrockFeedback=true` to generate coaching; otherwise a completed review can return `feedback: null`.

### Accounts (Cognito sign-in)

Set these two values to turn on accounts. Both are outputs of the stack in `infra/speakup.yaml` (`UserPoolId` and `UserPoolClientId`), and neither is a secret:

```bash
NEXT_PUBLIC_COGNITO_USER_POOL_ID=us-east-2_xxxxxxxxx
NEXT_PUBLIC_COGNITO_USER_POOL_CLIENT_ID=xxxxxxxxxxxxxxxxxxxxxxxxxx
NEXT_PUBLIC_SPEAKUP_API_URL=https://<api-id>.execute-api.us-east-2.amazonaws.com
```

With accounts on:

- **SIGN IN** in the top-right corner opens a sign-in popup. People can sign in, create an account, and enter the code Cognito emails them.
- **+ New presentation** opens the same popup for signed-out visitors, then opens the form once they sign in.
- Every API call sends the person's Cognito access token as `Authorization: Bearer`. The API's JWT authorizer checks it, and the backend stores projects and recordings under the token's `sub`. This is what keeps each person's history for progress charts.
- The guest bridge is not used.

Add `NEXT_PUBLIC_COGNITO_DOMAIN` (the stack output `CognitoDomain`) to show **Continue with Google** in the popup. It sends people through Cognito to Google and back to `/auth/callback`, which finishes sign-in and returns them to the page they started from. Google sign-in leaves the page, so the popup warns when something unsaved, like a recording, would be lost. Signing out a Google user also ends their Cognito session. Setting up the Google side is in `infra/README.md`.

Without the Cognito values, nothing changes: the guest bridge or the local preview works as before, and no sign-in button shows. Passwords go straight from the browser to Cognito (SRP). MFA, password reset and the production stack are not handled yet. Code: `lib/auth.tsx`, `lib/google-sign-in.ts`, `components/AccountButton.tsx`, `components/SignInDialog.tsx`, `app/auth/callback/page.tsx`.

The standalone `/login` page uses the same form as the account popup.

### Recording and submission boundary

On **New presentation** and **New attempt**, opening the form, microphone setup, the 3–2–1 countdown, recording, pausing, resuming, previewing, cancelling, and recording again stay in the browser. The form scrolls into view when opened. **Pause recording** freezes the active recording timer and level meter and stops the current live speech-recognition session. **Resume recording** shows the same single top 3–2–1 countdown before capture and live recognition continue in the same take; cancelling that countdown keeps the take paused. Stopping during the countdown saves the paused take. The configured duration limit counts active recording time, not time spent paused. After a recorded take, **Record again** asks for confirmation; the current take remains available through microphone setup and the countdown, then is replaced when the new recording starts. Confirming with **Don’t show again** stores only `speakup-skip-record-again-confirmation=true` in this browser's `localStorage`. Cancelling does not save that choice. The preference survives reloads on this browser profile, is not account-scoped, and is removed by clearing site data.

Set `NEXT_PUBLIC_SPEAKUP_AWS_STREAMING=1` at build time after deploying the AWS session route. Signed-in users then send microphone audio directly to Amazon Transcribe while recording. Pause ends the stream, and resume starts a fresh session. Signed-out practice still records and can be submitted after sign-in. Without the setting the recorder uses browser `SpeechRecognition` where available, which may send audio to the browser vendor.

The live text and pace are provisional, and the recorder can still save and submit a take if the stream fails. The scored review uses the submitted audio and the backend's timed transcript. Live filler counts are omitted.

In live mode, the page makes read-only `/session`, `/projects`, `/account/limits`, and existing-recording requests to load account data. Recorder interactions add no SpeakUp API requests. **Score Audio** is the explicit submission action in account mode on the home form, guided warm-up, and New attempt page: it creates a project when needed, reserves an upload, and PUTs the audio to the signed S3 URL. In demo mode, submission saves to the browser preview rather than AWS.

The development API contract supports `/recordings/{recordingId}/review` with Bedrock categories and anchored moments when coaching is enabled. The frontend reads the transcript, analysis, and feedback artifacts if that route returns 404; the feedback artifact also includes the structured coaching fields. This response has not been verified through an authenticated browser flow against the deployed stack. A local guest session uses a process-local signing secret unless `SPEAKUP_DEV_GUEST_SECRET` is set, so restarting or reloading the development server may start a new guest session.

## Hosting on Vercel

The site deploys with the Vercel CLI from this folder (`frontend/web`), so the Vercel project's Root Directory stays `.`. Setting it to `frontend/web` as well would point Vercel at `frontend/web/frontend/web`. `.vercelignore` is an allowlist: the CLI uploads only `app`, `components`, `lib`, `data`, `public` (without `public/demo`), the package files, `next.config.ts` and `tsconfig.json`. `vercel link` writes a token to `.env.local`, and the allowlist keeps it, test output and demo audio off Vercel.

```bash
npx vercel link            # once; choose the team scope and project
npx vercel deploy --prod   # build on Vercel and publish to the production domain
```

With no environment variables set in the Vercel project, the build is a sample-data demo: every page shows a **SAMPLE-DATA DEMO** banner, and nothing reaches AWS. The demo clip is not uploaded, so the seeded review has no playback. To connect AWS, set the account variables from [Accounts](#accounts-cognito-sign-in) in the project's Production environment and redeploy. Never set `SPEAKUP_DEV_GUEST_MODE` there. The backend accepts only exact origins (`CorsAllowedOrigin` plus an optional `AdditionalCorsAllowedOrigin`), so use the stable production domain, `https://ds3speakup.vercel.app`; preview URLs change with every deploy and never pass CORS.

## Tests

```bash
npm run test       # unit and component/integration tests
npm run test:coverage # instrument frontend source for unit/integration coverage
npm run test:all   # coverage, production build, and browser tests
```

The browser suite runs against a local production server on port 3102. It uses the local demo fixtures and browser storage; it does not need the backend or AWS. On macOS it uses installed Google Chrome when available. Microsoft Edge also works: set `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` to its binary. On other systems install Playwright Chromium with `npx playwright install chromium` or set `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` to a Chromium-compatible browser.
Build the demo suite with `NEXT_PUBLIC_SPEAKUP_API_URL` empty, including when `.env.local` sets the live bridge URL: `NEXT_PUBLIC_SPEAKUP_API_URL= npm run test:all`. Otherwise the browser suite runs against live mode and its fixture assertions fail. Use the configured Turbopack build for visual checks; it runs the app's Tailwind loader. The webpack fallback compiles the app but does not run this project's Turbopack Tailwind loader by itself.
Run `npm run build` first when invoking `npm run test:e2e` by itself; `npm run test:all` includes the build.
The coverage report measures unit and integration execution of the frontend source. Browser tests are reported separately by Playwright.

### Live API browser QA

The live-mode suite builds the app with `NEXT_PUBLIC_SPEAKUP_API_URL=/api/speakup`, then intercepts the development guest bridge API calls and signed S3 `PUT` in Playwright. It does not contact AWS and does not use the local demo fixtures.

```bash
npm run test:e2e:live
```

This command runs a production build first, then `e2e/live-api-flow.spec.ts` on port 3103. The suite checks that recorder selection causes no additional API requests or writes before **Score Audio**. It also covers project creation, signed upload, processing-to-complete transitions, reload during processing, transcript/metrics/feedback rendering (including nullable feedback and the deployed API artifact fallback), failed processing, and a 429 rate-limit response. Set `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` when a compatible Chromium browser is not installed.

The demo browser suite uses a mocked microphone to check the start and resume countdowns, Pause / Resume, and local preview. Unit tests also cover cancelling or stopping during the resume countdown, transcript continuity, the active-time limit, and browser pause/resume errors. These checks do not verify a physical input device, browser speech-service latency, or a deployed upload.

## Loading states

The home page keeps its heading and controls visible while the presentations section shows `HomeSkeleton`. Project, New attempt, Analyzing, and Results routes each have a route `loading.tsx` and an in-page skeleton while account data initializes. Results can show a smaller `ReviewSkeleton` while review details load. The static Rubric page has no skeleton. Fast loads may complete before a skeleton becomes visible.

## Try the flow

1. On the home page, choose **New presentation** and upload or record audio. A title is optional; the presentation is created only when you choose **Score Audio** in live mode. You can also open the seeded [Demo Day presentation](http://localhost:3000/projects/project-demo-day).
2. For another attempt in an existing presentation, choose **New attempt**. Preview or discard the audio before starting the demo processing flow.
3. Watch the recording move through simulated processing stages, then open its review. The local recording can be played during this browser session.
4. The seeded [sample review](http://localhost:3000/recordings/8f2d9305-51f8-5ea1-9dbf-d5fc94b87f08) shows a real 2-minute demo talk: its transcript, timeline markers, scores and summary (see [Results page](#results-page)). Those artifacts belong only to that recording. New recordings show no invented scores.

Presentation and recording state is held in `lib/demo-store.tsx`, seeded from `data/`, and saved in browser `localStorage`. Recording audio uses an in-memory object URL, so playback is unavailable after a full page reload. Clear the `speakup-frontend-demo-v1` localStorage entry to reset the preview.

## Results page

`/recordings/{recordingId}` is ordered for understanding first and detail second:

1. **Header.** Presentation and take, date and length, and **Practice again**.
2. **Your takeaway.** One strength and one priority. With coaching they are the coach's first strength and first improvement moment, under the coach's summary. Older multiline coaching that includes headings, lists, or exercise tables is shown in a collapsed **Read detailed coaching** section with readable formatting instead of raw Markdown. Without coaching they are the highest and lowest rubric scores, each labelled "From your measurements", and a note says coaching isn't available. "Strength" is only used for a score of 3 or 4 (otherwise "Closest to target"). Measures that tie for the top score are named together, and no strength is singled out when every score is level. There is no overall score.
3. **Your scores.** One concise card each for speaking rate, filler words and pauses inside sentences: measured value and unit, score out of 4, target, and one line of interpretation (the coaching for that metric, or the plain difference from target labelled "Measured"). **About this score** opens the definition, the rubric tip and the full rubric.
4. **Listen back.** One dark panel, two columns on wide screens: playback, timeline markers and **Moments to replay** on the left, the synced transcript on the right. The `<audio>` element's `currentTime` is the only playback clock; the time display, progress bar, markers and transcript highlight all read it.
   - Markers: scored fillers (rose), pauses inside sentences (orange) and coaching moments (mint). Markers closer than 24 px merge into one with a count; **← Previous / Next →** step through them. Clicking a marker seeks there, plays, and scrolls its sentence into view.
   - Moments to replay: the coach's moments, or else the first fillers and longest pauses inside sentences. Each plays from its time and reveals its sentence.
   - Transcript: one button per sentence (click seeks to its start; a click on a word seeks to the word with a 0.5 s lead-in). The current sentence gets a slightly lighter background. Fillers are highlighted inline; pauses inside sentences show as ‖ and natural pauses between sentences as a quiet line between them.
   - Follow mode keeps the current sentence in view during playback. Scrolling the transcript yourself turns it off; **Resume following** or clicking a sentence turns it back on.
5. **Your next practice step.** One sentence: the coach's general next step, or else the rubric tip for the lowest score, labelled as a rubric tip.
6. **History.** Trend charts once two attempts are scored. With one, a line says another scored attempt is needed to compare.

The wording for the takeaway, evidence and next step is built in `lib/takeaway.ts`, and target comparisons in `lib/targets.ts`. Comparisons are plain subtraction; whether a value is on target is taken from the backend's score, never decided here.

Data each part uses, from the analysis and feedback payloads (no scores are recalculated here):

| Shown | Payload field |
| --- | --- |
| Filler markers and highlights | `analysis.filler_occurrences` |
| Pause markers, inside vs natural | `analysis.pauses[].inside_sentence` |
| Card values and scores | `words_per_minute`, `fillers_per_100_words`, `pauses_per_speaking_minute`, `rubric_scores` |
| Filler and pause counts on the cards | `filler_count`, `filler_words`, `watch_words`, `pauses_inside_sentences`, `pauses_between_sentences` |
| Coaching moments, per-metric coaching, summary | `feedback.moments`, `feedback.categories`, `feedback.feedback` (schema 2) |

Not shown because the payloads don't include it: times for watch-list words (only counts exist), so they appear as a count on the fillers card rather than on the timeline.

Motion uses the tokens in `app/globals.css` (CSS transitions, 200 ms or less). With reduced motion on, colour and opacity changes stay and movement is removed.

### Shared example project

In live mode the home page loads a read-only “Example speeches” project from
`GET /examples`. Its two reviews use the same results page as personal recordings,
including audio playback from short-lived S3 URLs, timed transcript, rubric scores,
filler and pause markers, and available coaching. The examples are kept out of
“Your presentations” and cannot accept new attempts. The backend source IDs are
fixed in `infra/lambda/api/index.py`; the browser never chooses an owner or S3 key.
The development guest bridge supports these reads. The deployed API routes require
a Cognito JWT; this frontend still needs a production Cognito sign-in client before
an authenticated production user can reach them.

### Demo audio

The seeded review's transcript and analysis in `data/demo/` were produced by the backend scorer from `public/demo/sample-take.mp3`, an excerpt of a public ACL 2022 conference talk. The mp3 is not committed (`.gitignore`). Ask a teammate for the file and place it at `public/demo/sample-take.mp3` to hear playback. Without it, the page shows "This recording could not be loaded." and turns off playback and transcript seeking; the transcript, markers, scores and summary still display.

## Theme

The app is set in a dusk jungle, after the DS3 dinosaur mascot. The product name stays SpeakUp.

- **Layout.** Every page, the nav and the footer share one column (`pageColumn` in `components/PageHeading.tsx`, 1152px). Body text is 16 to 18px, metadata 14px, and monospace is kept for short details such as times.
- **Colours.** Tokens live at the top of `app/globals.css`. Light theme is a parchment page with navy ink; dark theme is a navy night page with cream ink. In both, the header and task panels are framed navy (`.frame-panel`: a cream frame between dark outlines), the one primary action on a screen is amber, and the mascot's violet marks selected states. `tests/unit/contrast.test.ts` reads the tokens and checks every text pairing is at least 4.5:1.
- **Type.** Pixelify Sans (`font-pixel`) is only for the wordmark, page titles, the guide's title and the sign-in heading. Everything people read at length, including controls, transcripts, metrics, feedback and presentation names, is DM Sans. Titles with numerals ("2-minute practice speech") also use DM Sans, because the pixel "2" reads like an "8".
- **Artwork.** The supplied dusk-jungle painting is served from `public/scenery/` as pre-sized WebP files: the whole scene on wide screens and a portrait crop on phones (`components/DuskScene.tsx`). It appears only on the home page, over a navy gradient that keeps text legible if the image fails. Working screens stay calm.
- **Walkthrough.** A first visit to the home page (no presentations yet) shows a welcome from the dinosaur inside the dusk scene: a framed dialogue box in the hero, part of the page rather than a modal, so nothing is dimmed and focus is not moved (`components/Walkthrough.tsx`, `SceneGuide`). Escape, "Skip intro" or "Got it" dismiss it and remember that. "Show me around" then moves to coachmarks: a non-modal panel that outlines the real controls (`data-tour` attributes) while the page stays usable. On wider screens it sits beside the control and follows it while scrolling; on phones, or when the control is out of view, it docks at the bottom. The recorder and results pages show their own tips once, only after a finished welcome and only while nothing is recording, unsaved or signing in. Text appears gradually; any activation shows the whole message and the next one moves on; nothing advances on its own; screen readers get whole messages; reduced motion shows text at once and stops the guide's small talking movement. The walkthrough never asks for the microphone, records or uploads. Progress is kept in this browser only (`lib/tour.ts`, key `speakup-walkthrough`; the older intro and returning-visitor flags count as done), so another browser or device starts fresh. "Show me around" in the home page's Help menu starts it again. There is no sound. Beside a recorder, the guide's bubble follows the recorder's state, stays quiet while recording, and after an error points to the error message, which the recorder always shows itself (`lib/recorder-bubble.ts`).
- **Motion.** Small and functional: button presses, analysis progress and the recording dot. All of it stops when the system asks for reduced motion. The mascot is a still image.

### Mascot

The mascot is the approved artwork in `public/mascot/`: three transparent PNGs, used as supplied.

| File | Used for |
| --- | --- |
| `mascot-neutral.png` | Welcome, empty states, loading, success, errors and unavailable content |
| `mascot-recording.png` | Ready to record and recording |
| `mascot-results.png` | Transcript, scores and feedback |

`components/Mascot.tsx` crops each file to its artwork, so all three draw at the same size and sit on the same baseline. The image never changes with state. State is shown beside it in ordinary text and small badges: `MascotState` adds loading dots or a warning badge, `MascotCoach` adds a speech bubble, and the recorder shows a red dot and timer. Do not redraw the mascot, recolour it or add expressions; to change it, replace the PNGs and update the `ART` bounds in `Mascot.tsx`. The project owner has also supplied a pixel-art neutral pose, used for the guide's welcoming and neutral states (walkthrough, loading, empty and error panels, processing): `public/mascot/pixel-guide-neutral*` via `components/PixelGuide.tsx`, trimmed of its transparent margin and served at its own proportions. It is a single pose; recording and results states still use the original PNGs until matching pixel poses exist. Guide portraits sit on a small crop of the dusk-jungle artwork (`public/scenery/guide-portrait-320.webp`). `app/icon.png` and `app/apple-icon.png` are crops of the neutral file's head.

## Known issue: an unexpected pause in one browser test

The browser test "replays a pause from the word before it, in a real audio
element" (`e2e/demo-flow.spec.ts`) occasionally fails because playback stops
early. In logged runs, the audio element received a `pause` event while it was
healthy:
- it had enough data, and there was no buffering, error or end event;
- the element was not replaced and the page was not hidden;
- no call went through the element's `pause()` method.

Those causes are ruled out for the logged runs. Not ruled out:
- the browser's media handling;
- the test's silent audio, served through request interception;
- the test's fixed timing.

The cause is unknown. Whether pauses on the hosted site are related is also
unknown, because no hosted session has been logged. When it fails, keep the
test output before rerunning.

## Known issue: an unexpected pause in one browser test

The browser test "replays a pause from the word before it, in a real audio
element" (`e2e/demo-flow.spec.ts`) occasionally fails because playback stops
early. In logged runs, the audio element received a `pause` event while it was
healthy:
- it had enough data, and there was no buffering, error or end event;
- the element was not replaced and the page was not hidden;
- no call went through the element's `pause()` method.

Those causes are ruled out for the logged runs. Not ruled out:
- the browser's media handling;
- the test's silent audio, served through request interception;
- the test's fixed timing.

The cause is unknown. Whether pauses on the hosted site are related is also
unknown, because no hosted session has been logged. When it fails, keep the
test output before rerunning.

## Code map

| Path | Purpose |
| --- | --- |
| `app/` | Presentation, recording, status, and review routes |
| `lib/live-store.tsx` | API state, uploads, status, review, and playback URLs |
| `lib/demo-store.tsx` | Local preview state and simulated status progression |
| `app/api/speakup/` | Development-only server bridge to the protected API |
| `lib/api.ts` | HTTP API and signed upload client |
| `lib/recordings.ts` | Pure selectors and display formatting |
| `components/RecorderUploader.tsx` | Microphone capture with one start/resume countdown, Pause / Resume, live transcript and pace, level meter, file selection, and local preview |
| `components/Mascot.tsx`, `MascotCoach.tsx`, `MascotState.tsx` | The approved mascot PNGs, the framed portrait and speech bubble, and loading, empty and error panels |
| `components/DuskScene.tsx`, `components/Scenery.tsx` | The home page artwork, and the footer |
| `components/PixelGuide.tsx`, `components/HelpMenu.tsx` | The pixel guide pose; the home page's Help menu (how SpeakUp works, show me around) |
| `components/Walkthrough.tsx`, `lib/tour.ts` | The first-time walkthrough (welcome, coachmarks and contextual tips) and its saved progress |
| `components/NavLinks.tsx`, `components/Icon.tsx` | Main navigation with the current page marked; small SVG icons for button labels |
| `app/how-it-works/` | The record, processing, review and practice explainer (scoring details stay on `app/rubric/`) |
| `components/ProgressCharts.tsx` | Single-attempt summary with target comparison, or trend charts once two attempts are scored |
| `components/AudioReviewPlayer.tsx` | Playback controls and timeline markers |
| `components/SyncedTranscript.tsx` | Transcript synced to playback, with follow mode |
| `components/ScoreCards.tsx` | Concise metric cards with an expandable rubric |
| `components/ResultsSummary.tsx` | Takeaway, moments to replay, and the next practice step |
| `lib/takeaway.ts`, `lib/targets.ts` | Wording for the takeaway and next step; target comparisons |
| `lib/markers.ts` | Building and clustering timeline markers |
| `lib/transcript.ts` | Sentences, the playing sentence, and pause placement |
| `data/` | Seed API payloads for this frontend preview; `data/demo/` holds the seeded review |

`frontend/sample-payloads/` contains the original example API payloads. The runtime reads only `frontend/web/data/`; when refreshing demo examples, update that set deliberately and keep recording IDs consistent across transcript, analysis, and review. The seeded review comes from `data/review.json` (the `GET /recordings/{recordingId}/review` response) plus `data/analysis.json` for the filler and pause markers.

The AWS API contract is documented in [docs/aws-payload-api.md](../../docs/aws-payload-api.md).

## Integrated MVP features

The interactive demo also retains `/rubric`. The review transcript preserves punctuation,
filler highlighting, and clickable timestamps with a 0.5-second lead-in when audio is
available. Seed feedback stays attached to its original recording; new local recordings
do not receive sample analysis.

The seeded review uses `data/demo/` (see [Demo audio](#demo-audio)).
`data/transcript.json`, `data/analysis.json` and `data/feedback.json` remain as short
API payload examples and test fixtures; the app no longer shows them. `data/feedback.json`
was written for that short example, so the demo clip has no coaching.

## Recording management

Presentation history offers Delete for eligible saved takes. Its confirmation
shows the configured recovery period. Trash is linked from My presentations
and is also available at `/trash`. It shows the server's recovery deadline,
supports pagination and restore, and requires typing the recording ID before
permanent deletion. A pending purge remains visible for retry. Curated shared
examples are read-only. Attempt numbers follow the remaining visible history;
restoring a take repositions it by its original creation time.

Regular presentations have an optional description (up to 2,000 characters),
displayed as text on their history page. Warm-ups keep their generated
descriptions. Score Audio submits the take for transcription, measurements
and feedback. Takes under 60 seconds of speaking time remain Not scored.

Local sample mode persists deletion and restoration in this browser without
AWS requests. Locally recorded audio URLs last for the current tab session,
as before, so restoration after a browser refresh may have no audio preview.
Recorded demo takes can still be restored in history. Permanent deletion
removes their local review data as well.

Hosted Trash requires the new authenticated API route and metadata contract.
Deploy the API ZIP and updated template first, then deploy this frontend using
the existing Production API and Cognito settings. Until the backend update,
Trash reports a load failure with retry. See `infra/README.md` and
`docs/aws-payload-api.md` for the backend handoff.


### Practice and recording actions

A presentation groups attempts at the same talk. The home page explains this
beside New presentation and keeps the guided warm-up as its own starting path.
The dinosaur introduction stays inline in the scenery.

Before capture, the recorder suggests speaking for 90–110 seconds. Scoring still
requires 60 seconds of measured speaking time excluding detected pauses.
The timer includes pauses. Shorter submitted audio can have a transcript and
measurements with Not scored results. Account-mode submission is labeled
Score Audio, with upload/transcript/measurements/feedback guidance beside it.
Sample-data submission is labeled Analyze demo recording.

Your attempts uses a compact green Review → button for completed takes, including
local takes without scores. Each editable take has an Actions for Take NN menu
with Move to Trash, including failed takes. The same menu sits beside the results
heading. It opens the existing confirmation, focuses Cancel, supports Escape,
and returns focus to the menu trigger on cancellation. A failed request stays in
the review with its error. Successful deletion there returns to the presentation
with a Recording moved to Trash status message. Examples stay read-only.

Results point to replaying evidence and adding a New attempt in the same
presentation to compare measurements. Trash remains a secondary home link.
