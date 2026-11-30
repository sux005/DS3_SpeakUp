# Setup

You only need the steps for the part you are working on.

| I want to... | Steps |
| --- | --- |
| Run the tests or work on scoring and the API code | 1, 2, 3 |
| Work on the web app | 1, 4 |
| Run noise cleanup on my own audio | 1, 5 |
| Run a recording through the real AWS pipeline | 1, 2, 6, 7 |
| Deploy or change AWS resources | 1, 2, 6, then [infra/README.md](../infra/README.md) |

## 1. Install the tools and clone the repo

You need Git, plus:

- **Python 3.13** for the main code and tests
- **Python 3.11** only for noise cleanup (DeepFilterNet needs it)
- **Node.js 20.9 or newer** only for the web app
- **AWS CLI 2.32 or newer** only for AWS work

On macOS with Homebrew:

```bash
brew install git python@3.13 python@3.11 node awscli
```

On Windows, install the same tools from their websites. Then:

```bash
git clone https://github.com/sux005/DS3_SpeakUp.git
cd DS3_SpeakUp
```

## 2. Set up Python and run the tests

macOS and Linux:

```bash
python3.13 -m venv .venv
source .venv/bin/activate
python -m pip install --upgrade pip
python -m pip install -r requirements-dev.txt
cp .env.development.example .env.development
```

Windows PowerShell:

```powershell
py -3.13 -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements-dev.txt
Copy-Item .env.development.example .env.development
```

Run the tests:

```bash
python -m pytest -q --basetemp .test-tmp -p no:cacheprovider
```

Everything should pass. The tests do not need AWS, audio files or model downloads.

`.env.development` holds resource names, not passwords. Never put AWS keys in it.

## 3. Score a transcript on your computer

The same scoring code the AWS pipeline uses can run on any transcript with word
timestamps (raw Amazon Transcribe JSON, a SpeakUp transcript, or local Whisper
output):

```bash
python scripts/calculate_wpm.py frontend/sample-payloads/transcript.json
python scripts/count_fillers.py frontend/sample-payloads/transcript.json
```

The sample transcript is only five words long, so it prints
`"rubric_status": "insufficient_speech"` and no score. Use a real transcript to
get scores.

To make a transcript from your own audio without AWS, install the optional
Whisper model and see [Local transcription](#9-local-transcription-and-accuracy-review):

```bash
pip install -r requirements-transcription.txt
```

## 4. Run the web app

```bash
cd frontend/web
npm install
npm run dev
```

Open http://localhost:3000. Pick how it runs:

| Mode | What you need | What happens |
| --- | --- | --- |
| Sample data (default) | Nothing | Uses `frontend/web/data/`. Recordings stay in your browser and get no real scores |
| Live, guest session | AWS access ([step 6](#6-get-aws-access)) | Your local server talks to the dev stack for you. No sign-in |
| Live, with accounts | The stack's Cognito IDs | People sign in, and each person's recordings are stored under their account |

For the guest session, run this instead of `npm run dev` (it only works on your
own computer, never in production):

```bash
AWS_PROFILE=speakup-dev SPEAKUP_DEV_GUEST_MODE=1 NEXT_PUBLIC_SPEAKUP_API_URL=/api/speakup npm run dev
```

For accounts, put these in `frontend/web/.env.local`. The values come from the
stack outputs (`UserPoolId`, `UserPoolClientId` and the API URL). None of them
are secrets:

```bash
NEXT_PUBLIC_SPEAKUP_API_URL=https://<api-id>.execute-api.us-east-2.amazonaws.com
NEXT_PUBLIC_COGNITO_USER_POOL_ID=us-east-2_xxxxxxxxx
NEXT_PUBLIC_COGNITO_USER_POOL_CLIENT_ID=xxxxxxxxxxxxxxxxxxxxxxxxxx
```

The API only accepts requests from the stack's `CorsAllowedOrigin`
(`http://localhost:3000` by default) and, when set, one `AdditionalCorsAllowedOrigin`.
A hosted copy of the site needs its exact URL in one of them.

The results page plays a demo talk that is not in the repo, because we don't
commit audio. Without it the page still works and shows a "No audio file found"
note. To add it, see "Demo audio" in [frontend/web/README.md](../frontend/web/README.md). Screens, file layout and
tests are in [frontend/web/README.md](../frontend/web/README.md), and the API it
calls is in [docs/aws-payload-api.md](aws-payload-api.md).

## 5. Run noise cleanup on your own audio

DeepFilterNet needs its own Python 3.11 environment. Keep it separate from `.venv`.

macOS and Linux:

```bash
python3.11 -m venv .venv-audio-v2
source .venv-audio-v2/bin/activate
python -m pip install --upgrade pip
python -m pip install -r requirements-audio-model.txt
python -m src.audio.preprocess path/to/recording.wav results/prepared
```

Windows PowerShell:

```powershell
py -3.11 -m venv .venv-audio-v2
.\.venv-audio-v2\Scripts\python -m pip install -r requirements-audio-model.txt
.\.venv-audio-v2\Scripts\python -m src.audio.preprocess path\to\recording.wav results\prepared
```

The output files are explained in [Audio preparation](#8-audio-preparation-details).
`results/` is ignored by Git, so your audio stays on your computer.

## 6. Get AWS access

Ask the project lead for your own AWS sign-in. Never share logins or create
access keys. Then:

```bash
aws login --profile speakup-dev
aws sts get-caller-identity --profile speakup-dev
```

Use Region `us-east-2` for every command. Details and troubleshooting:
[docs/team-aws-access.md](team-aws-access.md).

## 7. Run a recording through the real pipeline

With `.venv` active and AWS access working:

```bash
python scripts/run_live_pipeline.py path/to/recording.wav
```

The script makes a test user, uploads the file the same way the web app will,
waits for the workflow to finish and saves a log of every step. Add
`--log path/to/log.jsonl` to choose where the log goes.

## 8. Audio preparation details

The audio-prep step sends 48 kHz mono audio to DeepFilterNet3. It uses the
cleaned audio when it passes a speech-preservation check, and otherwise falls
back to a dry/cleaned blend or the plain normalized audio. The original
recording is never overwritten.

Set up `.venv-audio-v2` as in [step 5](#5-run-noise-cleanup-on-your-own-audio), then:

```bash
python scripts/generate_audio_prep_example.py   # synthetic before/after example
python scripts/run_real_audio_qa.py             # private data/raw/SPEAKUP 1-6.mp4 clips
```

The example writes `reference.wav`, `enhanced_model.wav`, `enhanced_blended.wav`,
`diagnostic.wav` and a `report.json` that records the model settings, the
speech-preservation checks and which signal was picked. Real-clip QA goes to
`results/real_audio_qa/<clip>/` (ignored by Git) and are only rerun when the
input or settings change.

To make a level-matched A/B listening file:

```bash
python scripts/create_audio_ab_example.py \
  results/prepared/reference.wav results/prepared/diagnostic.wav \
  results/prepared/ab_example.wav
```

The old RNNoise backend is optional (`requirements-rnnoise.txt`, macOS 15 or newer).

## 9. Local transcription and accuracy review

This uses local Whisper (`small.en`), not Transcribe, so you can test without AWS.

```bash
pip install -r requirements-transcription.txt
python scripts/transcribe_local.py          # writes results/local_transcripts/<clip>/transcript.json
python scripts/create_review_templates.py   # prefills data/references/SPEAKUP x.json
```

A model transcript is a guess, not ground truth. To check accuracy, listen to
the recording, fix the `text` in the reference file and set
`"review_status": "reviewed"`, then compare:

```bash
python scripts/check_transcript_accuracy.py \
  "results/local_transcripts/SPEAKUP 1/transcript.json" \
  "data/references/SPEAKUP 1.json"
```

The checker rejects a reference whose source hash does not match. To check word
timestamps, play that stretch of audio, for example
`ffplay -ss 10 -t 5 -autoexit "data/raw/SPEAKUP 1.mp4"`.

`calculate_wpm.py` and `count_fillers.py` (step 3) work on these
transcripts too. Filler words are left out of the WPM word count, and the score
bands come from the rubric CSV ([format](rubric-csv-format.md)).

The full local test is opt-in because it runs all six private clips and
downloads `small.en` the first time:

```bash
SPEAKUP_RUN_LOCAL_E2E=1 python -m pytest -q tests/test_local_audio_e2e.py
```

## Setup problems

Most install problems on Mac (PyTorch, DeepFilterNet, missing Python versions,
Docker on Apple Silicon) are covered in [docs/macos-setup.md](macos-setup.md).

