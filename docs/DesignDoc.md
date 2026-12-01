# SpeakUp design overview

## Overview

SpeakUp is a practice tool for presentations. A speaker records a talk in the
browser or uploads a recording, and SpeakUp returns a transcript with timed
words and three delivery measures: speaking rate, filler words, and pauses
inside sentences. Each measure gets a 0–4 score from a published rubric. The
results page links every measure back to moments in the recording, so the
speaker can replay the exact place where they rushed, said "um", or hesitated.
Optional written coaching from a language model suggests what to try next.

SpeakUp keeps the original recording unchanged, prepares a separate copy for
analysis, and stores each speaker's presentations and attempts in their own
account. Repeating a talk as a new attempt shows how the measures change over
time.

The hosted demo at <https://ds3speakup.vercel.app> runs this frontend against
the development AWS stack (`speakup-dev`, `us-east-2`). Email sign-in is
enabled. Google sign-in and AWS live transcription during recording are built
but switched off in that demo; while recording, live text comes from the
browser's own speech recognition where the browser offers it. The rest of
this document explains the architecture and its design choices. The
[pipeline walkthrough](full-pipeline-walkthrough.md) covers runtime details,
and the [API contracts](aws-payload-api.md) and
[deployment instructions](../infra/README.md) cover interfaces and
infrastructure.

## Customer and problem

SpeakUp is aimed at students and early-career presenters who rehearse talks
on their own: class presentations, research talks, and interview or pitch
practice. Rehearsing alone gives little objective feedback on delivery. It is
hard to notice your own filler words while speaking, to judge whether you are
too fast or too slow, or to find where you hesitated without listening back
to the whole recording.

The intended benefits are:

- **Concrete measures** of pace, fillers, and hesitations, instead of a
  general impression.
- **Evidence in context:** each measure points to the moments in the
  recording that produced it.
- **Comparable repeats:** attempts of the same presentation can be compared,
  so a speaker can see whether practice is changing their delivery.

These are design intentions. This document does not report customer
interviews, surveys, or usability studies, and SpeakUp has not been evaluated
for whether it improves anyone's speaking. The user need is an assumption
informed by the team's own presentation experience and the research below.

## Background and prior work

The measures and their cutoffs come from published speech research and the
team's own experiments. The [research index](research/README.md) lists every
source; the main points are:

- **Rubric scale.** The 0–4 scale and its level names follow the Public
  Speaking Competence Rubric (Schreiber et al., 2012). The
  [rubric overview](research/RUBRIC_README.md) explains each cutoff.
- **Speaking rate.** The 135–155 words-per-minute target draws on 2,273 TED
  talks (median 152 WPM) and on studies of lecture speed and listener
  preference ([rubric overview](research/RUBRIC_README.md)).
- **Filler words.** Laske & DiGennaro Reed (2024) found that listener ratings
  fell most at about 12 fillers a minute, while about 5 a minute did not lower
  perceived effectiveness; Niebuhr & Fischer (2019) studied fillers in real
  business presentations. SpeakUp scores um, uh, er, erm, ah, and qualifying
  "you know" per 100 words ([filler rubric](research/FILLER_RUBRIC.md),
  [filler word bank](research/FILLER_WORD_BANK.md)).
- **Pauses.** The pause-length thresholds draw on Goldman-Eisler's work and
  Campione & Véronis (2002). SpeakUp counts only pauses inside sentences
  against the speaker; pauses between sentences help listeners, so they are
  reported but not scored ([pause research](research/PAUSE_RESEARCH.md)).

The team also ran its own comparisons:

- **Speech-to-text choice.** The team hand-labelled 12 recordings. On the
  nine everyday-speech recordings (66 fillers), Amazon Transcribe found 90.9%
  of the fillers, against 81.8% for the best Whisper setup (turbo with a
  filler-heavy prompt). On the three TED talks, which had only 15 fillers,
  Transcribe found 53.3% and both prompted Whisper setups 6.7%; the team left
  those out of the decision because the count was too small. A detection
  counted if it fell within 1 second of a hand-marked filler. Transcribe was
  also cheaper at SpeakUp's scale than running a GPU server
  ([transcription model choice](research/TRANSCRIPTION_MODEL_CHOICE.md)).
- **Noise cancellation.** A six-clip comparison measured how much Whisper and
  Transcribe transcripts disagree with and without noise cancellation. It
  measures disagreement, not accuracy, and the samples are too few for a
  broad recommendation ([ASR noise comparison](asr-noise-comparison-2026-11-09.md)).
- **Pause detection.** On 220 hand-marked pauses across seven recordings,
  the revised method finds 205, up from 144 with the earlier word-gap
  clipping. It also flags 39 pauses the hand count skipped
  ([research index](research/README.md)). The revised method was deployed to
  the hosted demo on November 29, 2026 and applies to recordings analysed
  from then on (see the status table under [Goals](#goals)).
- **Rubric check.** Run on public talks, 15 of 18 TED talks scored a 4 for
  fillers, while two hand-checked thesis defences scored 0 and 1
  ([rubric overview](research/RUBRIC_README.md)). These samples are small and
  were chosen by the team, so they show the rubric separates polished and
  hesitant speech in these examples, not that it is valid in general.

## Goals

- **Measure delivery reproducibly.** Compute speaking rate, scored fillers per
  100 words, and inside-sentence pauses per speaking-minute in Python, and
  score them from the versioned rubric CSV. Scoring is deterministic for a
  fixed set of inputs: the timed transcript words, the acoustic pause inputs
  from audio preparation (or their absence), the rubric version, and the
  scoring code version. Each result records the rubric version, which pause
  method ran, and the producer versions of its transcript, analysis, and
  audio-preparation artifacts, which include the deployed build. A replay
  reuses the saved Transcribe output. Recording or uploading the same talk
  again is not guaranteed to give the same scores, because the Transcribe
  service and the audio-preparation build can change their output, and a new
  scoring version scores the same audio differently (analysis 5.0.0, for
  example, changed how pauses are detected and counted).
- **Show the evidence.** Link transcript words, fillers, and pauses to
  replayable moments in the original recording.
- **Support repeated practice.** Keep a speaker's presentations and attempts
  in their account, compare attempts within a presentation, and offer a short
  warm-up speech.
- **Keep coaching grounded.** Generate optional coaching only from saved
  measurements and the rubric bands, never let it change a score, and hide
  coaching that the results page detects contradicting the measurements
  (see the limits under [Non-goals](#non-goals)).
- **Protect recordings.** Keep audio private and owner-scoped, keep the
  original unchanged, and avoid losing an unsaved take in the browser.

**Scoring eligibility.** A recording gets rubric scores only when it has at
least 60 seconds of speaking time and at least one non-filler word. Speaking
time is the span from the first word's start to the last word's end, minus
the detected pauses. The 60-second minimum is stored in the rubric CSV. A
shorter recording still gets its transcript and measurements, but its status
is "insufficient speech" and all three scores are left empty rather than
guessed. Because speaking time excludes pauses, a recording whose first and
last words are more than 60 seconds apart can still be too short to score.
Speaking rate uses the full first-to-last-word span as its denominator, not
speaking time.

Current status of the main capabilities. "Hosted demo" means what is
deployed now: the Vercel frontend and the `speakup-dev` stack.

| Capability | Status |
| --- | --- |
| Record or upload, transcript, three scored measures, replayable moments | Implemented; enabled in the hosted demo |
| Email sign-in and owner-scoped storage | Implemented; enabled in the hosted demo |
| Attempt comparison within a presentation, warm-up speech | Implemented; enabled in the hosted demo |
| Written coaching from a language model (Bedrock) | Implemented; enabled in the hosted demo. The results page hides coaching that its checks find contradicting the measurements |
| Processor update (analysis 5.0.0): revised pause detection, revised comma-pause rule, and a coaching prompt that gives the model each measurement's band | Deployed to the hosted demo on November 29, 2026. It applies to recordings analysed from then on; earlier results keep their analysis 4.0.0 scores and coaching, so they are not directly comparable. Not yet checked on a new hosted recording |
| Live transcript and pace while recording | Enabled through the browser's speech recognition where available; the AWS Transcribe streaming option is built but not deployed or verified ([rollout plan](live-transcription-rollout.md)) |
| Google sign-in | Built; off in the hosted demo |
| Production stack with required MFA | Defined in the templates; not deployed |

## Non-goals

- **An overall judgment of speaking ability.** The scores cover three
  measurable parts of delivery. They do not assess content, structure,
  argument, slides, tone, volume, eye contact, or body language, and a high
  score does not mean a presentation is good overall.
- **Guaranteed-correct coaching.** Coaching text is generated by a language
  model and can be wrong. It supplements the measurements; it does not replace
  feedback from an instructor or audience. The checks on it are limited:
  - The processor checks only the reply's structure: valid JSON, every
    coaching category present, and moments that point to real transcript
    segments. It does not check what the text claims. After repeated invalid
    replies, the whole recording is currently marked failed, even though its
    transcript and measurements were saved.
  - The results page checks the coaching for the three scored measures, and
    the overview, with English word patterns. It catches a quoted score that
    differs from the saved score, a quoted band that does not contain the
    measured value, pause bands given in seconds, and advice in the wrong
    direction (such as "speed up" for a fast talk). If a measure's coaching
    fails a check, all of it is hidden. Failing overview sentences are
    removed.
  - These patterns can miss contradictions worded another way, and can hide
    correct coaching. The general coaching category and the notes on
    individual moments are not checked.
- **Real-time coaching.** During recording SpeakUp shows only a provisional
  transcript and pace estimate; scores and coaching come after the recording
  is submitted.
- **Comparison across different presentations,** including between a warm-up
  speech and a later presentation.
- **Speaker identification or a voice model.** A separate voice model has not
  been specified.
- **Processing audio without cloud services.** Transcription and coaching run
  on AWS, so recordings leave the speaker's device.
- **Production readiness.** The hosted demo uses the development stack;
  production security checks remain open (see
  [Security and risks](#security-and-risks)).

## Future and stretch scope

Work beyond the current demo. Nothing here is part of the MVP, and listing it
does not commit the project to building it.

**From the project brief.** The brief's "MVP vs. Stretch" section proposes
these as stretch and future work. They are proposals, not capabilities; the
status column notes any related work that already exists.

| Brief item | Kind | Status |
| --- | --- | --- |
| Video upload with audio extraction | Stretch | Not implemented. Uploads accept audio only (WAV, MP3, M4A, OGG, WebM). Audio preparation already uses FFmpeg, which a video path could reuse |
| Vocal intensity analysis | Stretch | Proposed in the [voice analysis contract](voice-model-contract-proposal.md); not implemented |
| Speech clarity indicators | Stretch | Not implemented. The brief keeps clarity a stretch item unless it can be validated, and not an objective pronunciation score |
| Advanced pause analysis | Stretch | Partly started: analysis 5.0.0 detects pauses acoustically, separates pauses inside sentences from those between them, and treats comma pauses as intentional. Further analysis, such as judging pause purpose, is not planned |
| Personalized improvement plans | Stretch | Not implemented. Each recording gets its own coaching; there is no plan across attempts |
| Richer progress insights | Stretch | Partly started: attempts of one presentation are compared in charts. Insights across presentations are not implemented |
| Additional model comparisons | Stretch | Partly done: speech-to-text compared Transcribe with Whisper setups, and coaching moved from Nova to GPT OSS 20B for availability. No further comparisons are planned yet |
| Conversational AI coach | Future | Not started |
| Real-time coaching | Future | Not started. The live transcript and pace estimate shown while recording are not coaching |
| Advanced personalization | Future | Not started |
| Multimodal analysis: body language, eye contact, facial expressions, slides | Future | Not started; SpeakUp analyses audio only |

**Other follow-ups from this build.**

| Item | Status |
| --- | --- |
| AWS live transcription while recording | Built; not deployed or verified ([rollout plan](live-transcription-rollout.md)) |
| Visual redesign with a guided first-visit walkthrough | In progress on a separate branch; not deployed |
| Deleting and restoring a recording | Delete, Trash, restore and typed-confirmation purge UI implemented on the recording-management branch. New paginated Trash route requires API/template deployment; live deletion/recovery verification remains pending |
| Deleting a presentation or an account (with its data) | Planned; needs new backend routes and permissions |
| Marking attempts scored by different analysis versions | Deferred; the API does not yet report the analysis version to the browser |
| Production stack with required MFA | Defined in the templates; not deployed |
| Opting out of AWS using Transcribe content | Proposed (see [Security and risks](#security-and-risks)); not checked |
| Evaluation with real students | Not started; the benefits above are intentions, not findings |
| Guide sound and more mascot expressions | Deferred |

## System architecture

```mermaid
flowchart LR
    Browser[Next.js browser app] -->|Sign in| Cognito[Cognito]
    Browser -->|JWT: metadata and reservation| API[API Gateway and API Lambda]
    Browser -->|JWT: open live session| API
    Browser <-->|Microphone audio and interim text| Live[Amazon Transcribe Streaming]
    API --> DDB[(DynamoDB metadata)]
    API -->|Short-lived signed PUT URL| Browser
    Browser -->|Original audio bytes| S3[(Private, versioned S3)]
    S3 -->|Object Created| EventBridge[EventBridge]
    EventBridge --> Trigger[Upload-trigger Lambda]
    Trigger --> DDB
    Trigger --> Workflow[Step Functions]
    Workflow --> Prep[Audio-prep Lambda]
    Prep --> S3
    Workflow --> Processor[Processor Lambda]
    Processor --> Transcribe[Amazon Transcribe batch]
    Transcribe --> S3
    Processor --> Scoring[Python metrics and rubric]
    Processor -.->|Optional coaching| Bedrock[Bedrock]
    Processor --> S3
    Processor --> DDB
    Browser -->|Poll status and read review via JWT| API
```

The deployed API validates a Cognito JWT and uses its subject as the owner ID;
the browser cannot choose another owner in a request. Local fixture mode does
not contact AWS. A development-only guest bridge can exercise the backend
without exposing AWS credentials to browser code; it is disabled in production.
See [frontend modes](../frontend/web/README.md) and the
[pipeline walkthrough](full-pipeline-walkthrough.md#current-scope).

### Recording workflow

1. **Capture and reserve.** The browser records or selects audio locally. On
   **Score Audio**, it creates a project if needed, calculates
   the file's SHA-256 and length, and calls `POST /uploads`. The API reserves an
   owner-scoped recording and returns a short-lived, checksum-bound S3 PUT URL.
2. **Upload and admit.** The browser sends the unchanged original directly to
   private S3. An S3 object event reaches the upload-trigger Lambda through
   EventBridge. It checks the reservation, object size, type, checksum, and
   scope before starting a deterministic workflow execution. Duplicate events
   or repeated requests do not start a second analysis for that recording.
3. **Prepare and transcribe.** Step Functions invokes audio preparation, which
   writes separate versioned WAV artifacts and a quality report without
   replacing the original. The processor starts or reuses an Amazon Transcribe
   job and polls with bounded waits and retries.
4. **Analyze and coach.** The processor normalizes timed transcript words,
   computes speech measures in Python, and applies the versioned rubric CSV.
   Optional Bedrock coaching uses persisted measurements as evidence; it does
   not calculate or replace scores. The workflow records terminal success or
   failure.
5. **Review.** The browser polls recording status, then requests the
   owner-checked review. The API reads private transcript, analysis, and
   optional feedback artifacts and returns public fields without internal S3
   keys or workflow identifiers.

The recorder keeps the original audio local until submission. With AWS live
transcription enabled, a signed-in browser calls `POST /transcription-streams`
when recording starts or resumes. The API returns a Transcribe WebSocket URL
that expires after 60 seconds if unused. Microphone audio goes directly to
Transcribe while recording, and the recorder displays interim text and
estimated pace. Pausing stops the stream. With AWS live transcription disabled,
the recorder uses browser speech recognition where available, which may use
the browser vendor's speech service. Filler scores and highlights come from
the completed batch review.

## Data and scoring

| Store | Contents | Access pattern |
| --- | --- | --- |
| DynamoDB | Owner-scoped projects and recordings, lifecycle state, compact summary metrics, and artifact references | Lists, status polling, and revision-guarded updates |
| Private S3 | Original and prepared audio, raw and normalized transcripts, detailed analysis, and optional feedback | Versioned artifacts read by the workflow or owner-checked API routes |

Step Functions passes IDs and object keys between stages instead of audio or
transcript contents. Recording revisions guard concurrent state changes, while
versioned artifact keys let a replay retain earlier results. The original
remains available even if preparation or a later stage fails. See the
[storage layout and lifecycle](full-pipeline-walkthrough.md#core-design-rule).

The active [rubric CSV](../src/scoring/rubrics/speaking-2026-10-31.csv) defines
eligibility and score bands. Python derives pace, scored fillers per 100 spoken
words, and inside-sentence pauses per speaking minute from timed words and
audio-preparation pause inputs, falling back to transcript gaps when acoustic
inputs are missing. Scores are deterministic; optional coaching text must stay
grounded in those measurements.

## Design rationale and tradeoffs

| Decision | Why this design | Cost or limitation |
| --- | --- | --- |
| Keep metadata in DynamoDB and large artifacts in S3 | Status and lists stay compact while audio and detailed JSON use object storage. | The API and workflow must manage artifact references and versions. |
| Upload directly to S3 with a signed URL | Audio avoids API Gateway payload limits and an unnecessary Lambda transfer. The browser receives no permanent AWS credentials. | A URL is usable by its holder until expiry; the reservation, signed headers, and checksum need validation. |
| Start work from an object event and coordinate it with Step Functions | Processing begins after the object exists; bounded retries, polling, and terminal states cover long-running stages. | Duplicate events and retries require deterministic execution names, hash claims, and recording revisions. |
| Preserve original audio and write prepared versions | Users can download the original and analysis can be replayed with a different preparation version. | Separate artifacts use additional storage. |
| Use Amazon Transcribe, deterministic scoring, and optional Bedrock coaching | In the team's small comparison, Transcribe captured more scored fillers than the tested Whisper setups; Python and the rubric keep scores reproducible even when coaching is unavailable. | Transcribe and Bedrock process content through AWS. The comparison is limited, and model feedback is not a source of measured scores. |

The [Transcribe comparison](research/TRANSCRIPTION_MODEL_CHOICE.md) records
measured recall, cost assumptions, privacy tradeoffs, and test-set limits. The
[pipeline walkthrough](full-pipeline-walkthrough.md) documents the upload,
retry, and replay behavior behind the other choices.

## Security and risks

The API requires a JWT for non-health routes and checks ownership on project,
recording, download, and review operations. The S3 bucket is private; uploads
and playback use short-lived signed URLs. Workflow logs omit execution
payloads, and application code must not log audio bytes, transcript text,
credentials, or signed URLs. The
[infrastructure security checks](../infra/README.md#development-security-check-2026-11-20)
record observed development controls and evidence limits. Template settings
alone do not establish deployed or production security.

| Risk | Current control or mitigation | Evidence gap or next action |
| --- | --- | --- |
| A user reads another user's recording | JWT subject and owner-scoped API reads; internal keys are not returned in public responses. | Run authenticated two-user checks against the deployed API. |
| A signed URL leaks or is reused | URLs expire after 15 minutes; upload headers bind type and checksum, and downloads require an owner check before signing. | Test upload/download boundaries and expiry; never log or persist URLs. |
| Audio or transcripts reach unintended services or logs | S3 is private, workflow logs omit payloads, and the recorder discloses when live microphone audio goes to a speech service. | Verify the proposed Transcribe opt-out and audit logs without printing user data. |
| Deployed permissions differ from intended IAM policy | Roles and bucket policy are defined in CloudFormation. | The November 20 IAM simulation reported an Organizations explicit deny; effective runtime permission remains unverified. |
| Production sign-in weakens required MFA | Production configuration requires TOTP and currently refuses Google sign-in because that path skips it. | Define and verify an MFA policy for Google users before enabling production Google sign-in. |
| A deleted Cognito domain remains a Google redirect | Deployment instructions require removing its redirect URI before stack deletion. | Include that cleanup in any future stack removal; the domain can be reclaimed. |
| Retained or deleted recordings persist longer than expected | Stateful resources are retained on stack deletion; lifecycle and purge behavior are documented separately. | Verify retention and permanent version purge in the deployed environment before promising deletion timing. |

### Security review (November 29, 2026)

This review covers the hosted demo: the Vercel frontend at
<https://ds3speakup.vercel.app> and the development stack `speakup-dev`
(account `110359221190`, `us-east-2`). It used only read-only checks, the
repository's tests, and earlier recorded findings. It made no cross-user,
destructive, or authenticated requests. It shows which controls were observed;
it does not guarantee the system is secure.

**Current observations (read-only checks on November 29):**

- **Storage.** The data bucket blocks all four kinds of public access, is not
  public by policy, enforces bucket-owner object ownership, encrypts by default
  (AES256), keeps versions, and denies requests that do not use TLS. Abandoned
  multipart uploads expire after 7 days and deleted object versions after 30
  days. Bucket CORS allows only `http://localhost:3000` and
  `https://ds3speakup.vercel.app`.
- **API.** Every route except `GET /health` uses the Cognito JWT authorizer,
  which checks this user pool's issuer and the app client as audience.
  Without a token, or with a malformed one, `GET /projects` returned 401. A
  CORS preflight from the hosted origin was allowed; one from an unlisted
  origin got no allow-origin header. The AWS live-transcription route is not
  deployed, matching the demo's setting.
- **Sign-in.** The app client has no client secret, uses SRP password
  sign-in and refresh tokens only, issues 1-hour access tokens and 7-day
  refresh tokens, supports token revocation, and hides whether an account
  exists. In this development pool, MFA is optional, anyone can sign up, and
  deletion protection is off.
- **Permissions and logs.** Each of the six Lambda functions has its own role
  with one inline policy and no attached managed policies. No Lambda
  environment variable name suggests a stored secret or access key. Lambda and
  Step Functions logs are kept for 14 days, and the workflow logs errors only,
  without execution data.
- **Frontend.** The production build contains no development guest bridge
  (`/api/speakup/session` returns 404). The site sends HSTS but no Content
  Security Policy or other security headers. Cognito tokens are kept in the
  browser's `localStorage` (the default for `amazon-cognito-identity-js`), so a
  script-injection bug could read them. `npm audit --omit=dev` reported no known
  vulnerabilities in production dependencies.

**Historical evidence, not rechecked:** the
[November 20 check](../infra/README.md#development-security-check-2026-11-20)
found an Organizations explicit deny in an IAM simulation of the API role, and
confirmed that the role policies limit object access to the bucket's `users/*`
prefix. Neither was repeated here.

**Source and test evidence:** on November 29, 137 backend tests passed for
the API handler, storage keys, signed S3 requests, repositories and processor
workflow. They cover owner-scoped keys and rejection of path traversal, owner
checks on artifact and delete routes, hiding other owners' recordings,
cursors bound to one owner and project, signed uploads bound to length,
checksum and owner, and rejection of workflow events or artifacts that belong
to another recording or rubric. These tests use mocks, so they show the code's
intent, not the deployed behaviour.

**Remaining gaps:**

- No authenticated two-user test has run against the deployed API, so
  cross-owner isolation, signed-URL boundaries and expiry, deletion, and version
  purge are unverified in AWS.
- The effect of the Organizations deny on runtime permissions is unresolved.
- There is no Content Security Policy, which matters more because tokens are
  in `localStorage`. Adding one needs a hash or nonce for the inline theme
  script.
- Development sign-in allows open sign-up with optional MFA. That suits a
  demo, but the production settings (required TOTP MFA, Google sign-in
  refused) exist only in templates; no production stack is deployed.
- The proposed opt-out from AWS using Transcribe content has not been
  checked.
- `cfn-lint` 1.58.0 reported zero findings for `infra/speakup.yaml` in `us-east-2`
  on `9e5689f`. CloudFormation Guard policy checks remain pending. The repository
  has no Guard rules file.

## Deployment status and validation

### Deployed and enabled

As of November 30, 2026, the hosted demo runs:
- the Vercel frontend at <https://ds3speakup.vercel.app>;
- the `speakup-dev` CloudFormation stack in `us-east-2`.

This hosting is already set up; nothing below needs to be redone to use the
demo. Enabled there:
- email sign-in;
- owner-scoped storage;
- recording and upload with batch processing through the deployed workflow;
- analysis 5.0.0, deployed November 29;
- Bedrock coaching (Mantle, `openai.gpt-oss-20b`);
- CORS for `http://localhost:3000` and the hosted origin;
- live words while recording, from the browser's own speech recognition.

### Built but not enabled

- **AWS live transcription.** The session route and its permission are not
  deployed, and the frontend flag is off. The
  [rollout plan](live-transcription-rollout.md) covers a narrow change set,
  verification, and rollback. With the flag on:
  - signed-in users get live words from Amazon Transcribe;
  - signed-out users are asked to sign in for live words;
  - recording and submission work either way.
- **Google sign-in.** Built and off; it stays off until the team decides how
  required MFA applies to Google accounts.
- **Production stack.** Defined in the templates, with required MFA and
  deletion protection; not deployed.

### Verification still pending

- One new non-private recording processed by the analysis 5.0.0 processor on
  the hosted demo. The deployment succeeded, but processing on it is unchecked.
- AWS live transcription end to end: authenticated stream, pause and resume,
  failure fallback (see the rehearsal checklist in the rollout plan).
- The authenticated two-user checks, the Organizations IAM deny, the Content
  Security Policy, and template linting listed under
  [Security and risks](#security-and-risks).
- Evaluation with real students (not started).

### Tests

Run backend tests with
`python -m pytest -q --basetemp .test-tmp -p no:cacheprovider`. Run frontend
checks from `frontend/web/` with `npm run lint` and `npm run test:all`. These
tests use mocks for AWS, so they show the code's intent, not deployed
behaviour.

### Reproducing the deployment (reference)

These steps describe how the hosted demo was set up and how to repeat it in
another environment or after a change. They are reference instructions, not
outstanding work. Optional integrations are marked.

1. Confirm the frontend's canonical HTTPS origin. Publish the updated API ZIP
   as a versioned deployment object, then review the `speakup-dev`
   CloudFormation change set in `us-east-2`. Add the exact origin as
   `AdditionalCorsAllowedOrigin` to keep `localhost` working, or set it as
   `CorsAllowedOrigin` when Google callbacks must use the hosted site.
   Preserve the deployed Bedrock mode, audio image digest, and
   other unchanged parameters. *(Optional, currently off)* Include the Google
   client ID and Secrets Manager reference if enabling Google sign-in.
2. Build the frontend with the API endpoint and Cognito outputs.
   *(Optional, currently off)* For Google, register Cognito's
   `/oauth2/idpresponse` with Google and verify that CloudFormation sets the
   site's `/auth/callback` on the Cognito client. *(Optional, currently off)*
   Enable AWS live transcription only after the
   [rollout plan](live-transcription-rollout.md)'s backend steps pass.
3. On the hosted URL, test email sign-in, microphone permission, provisional
   live text and pace where supported, and pause/resume. Submit a new non-private
   clip with at least 60 seconds of speaking time and check the timed transcript,
   rubric scores, and playback after processing. Use a second QA account to
   verify that the first account's recording cannot be opened. If a rollout
   enables Google sign-in or AWS streaming, test those features as well and
   confirm that recording and submission still work when streaming fails.
4. If AWS live transcription cannot pass rehearsal, rebuild with it
   disabled. If a backend update must be reverted, restore the previous
   template and versioned artifacts after reviewing the rollback change set.

The [infrastructure README](../infra/README.md#remaining-security-checks)
tracks remaining deployed checks, including authenticated isolation,
the Organizations IAM deny, and production security review.
