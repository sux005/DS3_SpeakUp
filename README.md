# SpeakUp

SpeakUp is a DS3 public-speaking coach. A student records or uploads a practice
talk, and SpeakUp scores three things on a 0 to 4 scale: speaking rate, filler
words, and pauses inside sentences. It then shows a timestamped transcript with
the fillers and pauses marked, plus written coaching feedback. It is designed to
help students improve through measurable feedback and repeated practice; it has
not been evaluated for whether it improves anyone's speaking.

**Status:** the AWS backend is deployed for development, and the web app in
`frontend/web` can run in three ways: on sample data with no AWS, connected to
AWS through a local guest session, or connected to AWS with email and password
accounts. See [docs/SETUP.md](docs/SETUP.md#4-run-the-web-app).

## Using SpeakUp

1. **Sign in.** Press **SIGN IN** in the top-right corner or open `/login`.
   Use your email and a password. New accounts get
   a 6-digit code by email to confirm. Your presentations and scores are saved
   to your account, so you can come back and compare your attempts over time.
2. **Start a presentation.** Press **+ New presentation**. Give it a title if
   you want, then record with your microphone or upload an audio file (WAV,
   MP3, M4A, WebM or Ogg).
3. **Record.** A 3-2-1 countdown starts the recording. While you talk you see a
   live transcript and a rough speaking pace. You can pause, resume, listen
   back, or record again before you send it. The app uploads the saved audio
   when you press **Start presentation with audio**. A live speech service may
   receive microphone audio while you record to show the live transcript.
4. **Wait for the analysis.** The page shows each step as it finishes. Press
   **See results** when it is done.
5. **Read your results.** You get a 0 to 4 score for speaking rate, filler
   words and pauses inside sentences, one strength and one thing to work on,
   and the transcript with fillers and pauses marked. Click a marker or a
   sentence to hear that part of your talk.
6. **Practice again.** Press **New attempt** on the same presentation. Once two
   attempts are scored, charts show how each score changed.

You can also start with **PRACTICE** for a two-minute warm-up. It gives you a
starting point and is saved as its own presentation: open it from **MY
PRESENTATIONS** and choose **+ New attempt** to compare your practice. It is not
compared with your other presentations. Sign in before
recording to use the live transcript when AWS streaming is enabled. If you
already recorded a warm-up while signed out, sign in to keep it. The saved
scores come from analysis
of the submitted audio. Live text and pace are estimates to use while speaking.

## How it works

![SpeakUp pipeline](docs/flowchart/speakup_flowchart.png)

1. The browser uploads the original recording straight to a private S3 bucket.
   The original is never changed.
2. The S3 upload event starts a Step Functions workflow.
3. **Audio prep** (Lambda container): converts the file to 48 kHz mono and
   removes background noise with DeepFilterNet3.
4. **Transcription:** Amazon Transcribe (en-US) returns the words with
   timestamps and punctuation.
5. **Scoring:** plain Python code in `src/scoring/` counts words per minute,
   fillers and pauses, then scores them with the rubric in
   [`src/scoring/rubrics/speaking-2026-10-31.csv`](src/scoring/rubrics/speaking-2026-10-31.csv).
6. **Feedback:** Amazon Bedrock writes structured coaching (an overview, four
   categories and timestamped moments) from the scores. It only runs when the
   stack is deployed with `EnableBedrockFeedback=true`. See
   [docs/bedrock-upload-pipeline.md](docs/bedrock-upload-pipeline.md).
7. Results are saved to S3 and DynamoDB, and the web app reads them through
   API Gateway after the user signs in with Cognito.

Step by step detail: [docs/full-pipeline-walkthrough.md](docs/full-pipeline-walkthrough.md).

## How we score

Each score runs from 0 to 4. The level names (Deficient to Advanced) come from
the Public Speaking Competence Rubric (Schreiber et al. 2012). The cutoffs are in
[`speaking-2026-10-31.csv`](src/scoring/rubrics/speaking-2026-10-31.csv), and
the full reasoning is in [RUBRIC_README.md](docs/research/RUBRIC_README.md).

| Metric | How it's measured | Score of 4 | Why these numbers |
| --- | --- | --- | --- |
| Speaking rate | Words per minute, first word to last. Pauses count as time, fillers don't count as words | 135 to 155 WPM. Too slow and too fast lose points the same way | Median of 2,273 TED talks is 152 WPM and of 100 conference talks is 140 WPM. The 4 band sits where they overlap. [More](docs/research/RUBRIC_README.md#1-speaking-speed-wpm) |
| Filler words | um, uh, er, erm, ah and "you know" per 100 spoken words | Under 2 | Listeners were fine with 5 fillers a minute and put off by 12 (Laske & DiGennaro Reed 2024). At 145 WPM that is 3.5 and 8 per 100 words, our 3 and 0 cutoffs. [More](docs/research/FILLER_RUBRIC.md) |
| Pauses inside sentences | Silences of 0.3 s or more mid-sentence, per minute of speaking time | Under 9 | 0.3 s is the top of the best cutoff range in De Jong & Bosker 2013. The bands come from 18 TED talks (median 9 a minute) and hesitant clips (about 15). [More](docs/research/PAUSE_RESEARCH.md) |

**Why per 100 words for fillers but per minute for pauses.** We picked the unit
that does not move with speaking speed, so fast talkers are not marked twice.
In 100 conference talks, fillers per minute tracked speed (r = 0.26) but fillers
per 100 words barely did (r = 0.09). Pauses were the other way around: per 100
words they tracked speed strongly (r = -0.52), per speaking minute they didn't
(r = -0.09).

## Models and why we picked them

| Step | Model | Why |
| --- | --- | --- |
| Noise cleanup | DeepFilterNet3 | Removes background noise while keeping speech, and runs on CPU inside Lambda. It barely changed pause results in our tests, so it is there for transcript quality |
| Speech to text | Amazon Transcribe (en-US) | Keeps um and uh, and gives word timestamps and punctuation. Caught 87.6% of 830 hand-labeled um/uh, vs about 10% for plain Whisper |
| Pause detection | Volume (energy) detector, with Silero VAD and Transcribe word gaps filling in | See below |
| Feedback | Amazon Bedrock (`openai.gpt-oss-20b` through Mantle, or Nova Lite) | Runs in `us-east-2`. The scores come from code, so the model only writes the wording |

### Pause detection: what we tried

We marked 104 pauses by hand, with start and end times, in 11 clips (TED talks,
conference talks, street interviews and a noisy store). Then we ran each
detector against those labels.

| Detector | What it is | Result on our hand labels | Decision |
| --- | --- | --- | --- |
| WebRTC VAD | Speech detector built for phone calls | Found 71% at its most sensitive setting, and 1 of 6 in the noisy store | Dropped |
| Volume (energy) | Measures the room's background level and flags stretches that stay near it for 0.3 s | Found 94% of the 104 pauses (62% with a 0.4 s cutoff) | Main detector |
| Silero VAD | Small neural network that decides if someone is talking | 89% of the pauses it reported were real. Treats laughter, clapping and breathing as not speech | Fills in pauses that aren't quiet |
| PANNs | General sound classifier | Only 38% of its pauses were real | Used only to see what fills a pause |
| Word gaps | Time between words in the transcript | Transcribe was within 0.03 to 0.08 s of our timings, Whisper off by about 0.2 s | Final check, and the fallback |

On two clips we marked blind, before seeing any output (a TED talk with 21
pauses and a class speech with 20), volume alone found 18 of 21 and 19 of 20.
Letting Silero and a word gap add pauses brought the TED talk to 20 of 21.
Each pause is then sorted as inside or between sentences from Transcribe's
punctuation plus a comma rule, which matched our labels about 86% of the time
on 185 pauses. Details: [RUBRIC_README.md](docs/research/RUBRIC_README.md#4-models-and-pause-implementation-tested-1109).

### Why not CrisperWhisper

CrisperWhisper, a Whisper model tuned to write fillers, caught 92.2% of the 830
labeled um/uh vs 87.6% for Transcribe. It also wrote more um/uh with no label
nearby (908 total vs 820), and the filler score is based on the total. Its
punctuation and word counts matched Transcribe's, it is licensed for
non-commercial research only, and it would need its own GPU hosting. Full
comparison: [TRANSCRIPTION_MODEL_CHOICE.md](docs/research/TRANSCRIPTION_MODEL_CHOICE.md).

## Setup

Install steps, running the web app locally, AWS access and running a recording
through the real pipeline are in [docs/SETUP.md](docs/SETUP.md).

| I want to... | Steps |
| --- | --- |
| Run the tests or work on scoring and the API code | 1, 2, 3 |
| Work on the web app | 1, 4 |
| Run noise cleanup on my own audio | 1, 5 |
| Run a recording through the real AWS pipeline | 1, 2, 6, 7 |
| Deploy or change AWS resources | 1, 2, 6, then [infra/README.md](infra/README.md) |
| Redeploy the website | [Hosting on Vercel](frontend/web/README.md#hosting-on-vercel) |

## Repository structure

```text
.
├── docs/
│   ├── research/            # Why the rubric, models and prompt are what they are
│   ├── flowchart/           # Pipeline diagram
│   └── *.md                 # API contract, pipeline walkthrough, AWS and setup guides
├── frontend/
│   ├── sample-payloads/     # Example API responses
│   └── web/                 # Next.js web app
├── infra/                   # CloudFormation templates and Lambda handlers
├── scripts/                 # Local scoring, QA, packaging and live pipeline runs
├── src/
│   ├── audio/               # Audio prep and noise cleanup
│   ├── aws_payload/         # Storage and recording lifecycle code for S3 and DynamoDB
│   ├── scoring/             # Rubric, fillers, pauses and the rubric CSV
│   └── transcription/       # Optional local Whisper transcription
├── tests/
├── notebooks/
├── results/                 # Local outputs, ignored by Git
└── models/                  # Downloaded model files, ignored by Git
```

## Docs

| Doc | What it covers |
| --- | --- |
| [docs/SETUP.md](docs/SETUP.md) | Install, run locally, AWS access, audio prep and local transcription |
| [docs/DesignDoc.md](docs/DesignDoc.md) | Architecture, data flow and design tradeoffs |
| [docs/full-pipeline-walkthrough.md](docs/full-pipeline-walkthrough.md) | Every step from upload to results, and which file does it |
| [docs/aws-payload-api.md](docs/aws-payload-api.md) | API routes and response shapes for the frontend |
| [docs/research/](docs/research/README.md) | Rubric, filler, pause and prompt research |
| [infra/README.md](infra/README.md) | Deploying, Lambda packages, costs and cleanup |
| [frontend/web/README.md](frontend/web/README.md) | Web app screens, file layout and tests |

## Testing

Unit tests cover scoring, the rubric CSV, the API handlers and the storage code.
Run them with `python -m pytest -q` (see [setup step 2](docs/SETUP.md#2-set-up-python-and-run-the-tests)).
The web app has its own tests, listed in [frontend/web/README.md](frontend/web/README.md).
GitHub Actions runs both sets of tests and the web lint on every pull request ([.github/workflows/tests.yml](.github/workflows/tests.yml)).

## Reproducing our results

- **Scores:** [setup step 3](docs/SETUP.md#3-score-a-transcript-on-your-computer)
  runs the same scoring code as the AWS pipeline on any transcript with word
  timestamps. The rubric checks in
  [docs/research/results/](docs/research/README.md#test-results) (TED talks,
  conference talks, thesis defenses, student speeches) were scored this way.
- **The full pipeline:** [setup step 7](docs/SETUP.md#7-run-a-recording-through-the-real-pipeline)
  sends a recording through the deployed AWS stack and logs every step.
- **What is not in the repo:** the research audio and our hand-labeled pauses
  and fillers. We don't commit audio, so the research scripts that need them
  are kept outside this repo. Each results file says which clips and settings
  it used.

## Limitations

- The pause bands come from 18 TED talks and a few hesitant clips. We still
  need more hesitant student speeches to check them.
- Transcribe puts periods where people pause, so a speaker who pauses for effect
  mid-sentence can have pauses sorted wrong (71% right on one TED talk vs 95% on
  a class speech).
- English only, since Transcribe runs with `en-US`.
- The live transcript and pace while recording are browser estimates. Only the
  scores from the uploaded audio are saved.
- Coaching text comes from a language model. The scores come from code, but the
  wording can be wrong, for example suggesting a pace outside the 135 to 155
  WPM target.

## Contributing

Work on your own branch and open a pull request into `main`. Only the project
managers or mentors merge. Never commit secrets, audio or large data files.
