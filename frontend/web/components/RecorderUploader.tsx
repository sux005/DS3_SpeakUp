"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Icon } from "@/components/Icon";
import { buttonClass } from "@/components/Button";
import { useAuth } from "@/lib/auth";
import { liveFeedback } from "@/lib/live-feedback";
import { startLiveTranscription, type LiveTranscriptionController } from "@/lib/live-transcription";
import { UNSAVED_RECORDING_WARNING, holdUnsavedRecording } from "@/lib/unsaved-recording";

export type RecorderStatus = "idle" | "countdown" | "recording" | "paused" | "ready";
/** What went wrong, so a page can respond without parsing the message. */
export type RecorderErrorKind = "file" | "microphone" | "control" | "submit";
export type RecorderError = { kind: RecorderErrorKind; message: string };
/**
 * What a page reports after onSubmit: "saved" once the take is confirmed saved,
 * or "cancelled" when the person backed out (for example by closing sign-in).
 * A failure throws. Only "saved" ends the recorder's unsaved-take protection.
 */
export type SubmitResult = "saved" | "cancelled";

type SpeechResult = { isFinal: boolean; 0: { transcript: string } };
type SpeechRecognitionSession = {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: { results: ArrayLike<SpeechResult> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
};
type SpeechRecognitionBrowser = Window & {
  SpeechRecognition?: new () => SpeechRecognitionSession;
  webkitSpeechRecognition?: new () => SpeechRecognitionSession;
};
type PaceSample = { second: number; wpm: number };

type RecorderUploaderProps = {
  maxAudioBytes: number;
  maxAudioDurationSeconds: number;
  onSubmit: (blob: Blob, filename: string) => Promise<SubmitResult> | SubmitResult;
  submitLabel?: string;
  /** Lets the page react (for example the mascot) as recording starts and audio is ready. */
  onStatusChange?: (status: RecorderStatus) => void;
  /** Lets the page react to the current error (null when there is none). The message itself is still shown here. */
  onErrorChange?: (error: RecorderError | null) => void;
  disabled?: boolean;
  live?: boolean;
  /** Show the "Upload audio" control. The practice speech turns it off so people speak live. */
  allowUpload?: boolean;
};

function formatDuration(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  return `${String(minutes).padStart(2, "0")}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
}

// How many recent level readings the meter shows, and how often it reads.
const METER_BARS = 48;
const METER_INTERVAL_MS = 80;
const SKIP_RECORD_AGAIN_CONFIRMATION = "speakup-skip-record-again-confirmation";
const silence = () => Array<number>(METER_BARS).fill(0);

// Live-text notices shown while recording. Several say the recording continues,
// which stops being true at Stop, so afterStopNotice() rewrites them then.
const NOTICE_CONNECTING = "Connecting to live transcription…";
const NOTICE_UNSUPPORTED = "Live transcription is not supported in this browser. Recording still works.";
const NOTICE_UNAVAILABLE = "Live transcription is unavailable. Your audio is still recording.";
const NOTICE_STOPPED = "Live transcription stopped. Your audio is still recording and can be analyzed after you submit it.";
function afterStopNotice(notice: string | null) {
  if (notice === NOTICE_CONNECTING) return null;
  if (notice === NOTICE_UNSUPPORTED || notice === NOTICE_UNAVAILABLE) return "Live text wasn’t available for this take. Your full recording is ready to analyze.";
  if (notice === NOTICE_STOPPED) return "Live text stopped partway, so it may be incomplete. Your full recording is ready to analyze.";
  return notice;
}
const joinTranscript = (left: string, right: string) => [left.trim(), right.trim()].filter(Boolean).join(" ");

// Pace colours follow the theme on ordinary cards and keep the night palette on
// forest panels (data-surface="dark"), where the recorder also appears.
const paceColors = {
  below: { stroke: "stroke-rust on-dark:stroke-amber", text: "text-rust on-dark:text-amber", marker: "bg-rust ring-rust on-dark:bg-amber on-dark:ring-amber" },
  target: { stroke: "stroke-teal on-dark:stroke-mint", text: "text-teal on-dark:text-mint", marker: "bg-teal ring-teal on-dark:bg-mint on-dark:ring-mint" },
  above: { stroke: "stroke-violet on-dark:stroke-rose", text: "text-violet on-dark:text-rose", marker: "bg-violet ring-violet on-dark:bg-rose on-dark:ring-rose" },
};

function PaceTrend({ samples }: { samples: PaceSample[] }) {
  if (samples.length === 0) {
    return null;
  }

  const first = samples[0];
  const last = samples[samples.length - 1];
  const x = (second: number) => first.second === last.second ? 300 : ((second - first.second) / (last.second - first.second)) * 600;
  const y = (wpm: number) => 84 - ((Math.max(100, Math.min(180, wpm)) - 100) / 80) * 68;

  return (
    <div className="mt-4 border-t border-line pt-4 on-dark:border-night-line">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <p className="font-mono text-xs uppercase text-teal on-dark:text-mint">Pace trend</p>
        </div>
        <span className="font-mono text-xs text-teal on-dark:text-mint">{formatDuration(first.second)}–{formatDuration(last.second)}</span>
      </div>
      <div className="mt-3 rounded-lg border border-line bg-card p-3 on-dark:border-night-line on-dark:bg-night/20">
        <svg className="block h-24 w-full" viewBox="0 0 600 100" preserveAspectRatio="none" role="img" aria-label={samples.length === 1 ? `Pace trend started at ${first.wpm} words per minute, with a target of 135 to 155` : `Pace trend from ${first.wpm} to ${last.wpm} words per minute, with a target of 135 to 155`}>
          <rect x="0" y={y(155)} width="600" height={y(135) - y(155)} className="fill-teal/15 on-dark:fill-mint/15" />
          <line x1="0" x2="600" y1={y(155)} y2={y(155)} className="stroke-teal/45 on-dark:stroke-mint/45" strokeDasharray="4 5" vectorEffect="non-scaling-stroke" />
          <line x1="0" x2="600" y1={y(135)} y2={y(135)} className="stroke-teal/45 on-dark:stroke-mint/45" strokeDasharray="4 5" vectorEffect="non-scaling-stroke" />
          {samples.length === 1 && <line x1="294" x2="306" y1={y(first.wpm)} y2={y(first.wpm)} strokeWidth="5" strokeLinecap="round" vectorEffect="non-scaling-stroke" className={first.wpm < 135 ? paceColors.below.stroke : first.wpm > 155 ? paceColors.above.stroke : paceColors.target.stroke} />}
          {samples.slice(1).map((sample, index) => {
            const previous = samples[index];
            return <line key={sample.second} x1={x(previous.second)} y1={y(previous.wpm)} x2={x(sample.second)} y2={y(sample.wpm)} strokeWidth="3" strokeLinecap="round" vectorEffect="non-scaling-stroke" className={sample.wpm < 135 ? paceColors.below.stroke : sample.wpm > 155 ? paceColors.above.stroke : paceColors.target.stroke} />;
          })}
        </svg>
        <div className="mt-1 flex justify-between font-mono text-xs text-muted on-dark:text-mint/80" aria-hidden="true"><span>{formatDuration(first.second)}</span><span>Time →</span><span>{formatDuration(last.second)}</span></div>
      </div>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-teal on-dark:text-mint"><span><span aria-hidden="true" className={`mr-1.5 inline-block size-2 rounded-full bg-current ${paceColors.below.text}`} />Below</span><span><span aria-hidden="true" className={`mr-1.5 inline-block size-2 rounded-full bg-current ${paceColors.target.text}`} />Target</span><span><span aria-hidden="true" className={`mr-1.5 inline-block size-2 rounded-full bg-current ${paceColors.above.text}`} />Above</span></div>
    </div>
  );
}

function extensionFor(file: File | Blob) {
  if (file.type.includes("webm")) return "webm";
  if (file.type.includes("mp4")) return "m4a";
  if (file.type.includes("mpeg") || file.type.includes("mp3")) return "mp3";
  return "wav";
}

// Only suggest uploading where the upload control exists (the practice speech has none).
function recordingStartMessage(error: unknown, canUpload: boolean) {
  const name = error instanceof DOMException ? error.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") return "Microphone permission was denied. Allow access in your browser and try again.";
  if (name === "NotReadableError" || name === "AbortError") return "The microphone is unavailable or in use. Check your input device and try again.";
  if (name === "InvalidStateError") return "The microphone disconnected before recording began. Check your input device and try again.";
  if (name === "NotSupportedError") return `This browser could not start audio recording. Try another browser${canUpload ? " or upload a file" : ""}.`;
  return `Recording could not start. Check your microphone and try again${canUpload ? ", or upload a file" : ""}.`;
}

export function RecorderUploader({
  maxAudioBytes,
  maxAudioDurationSeconds,
  onSubmit,
  submitLabel = "Analyze demo recording",
  onStatusChange,
  onErrorChange,
  disabled = false,
  live = false,
  allowUpload = true,
}: RecorderUploaderProps) {
  const { user, getAccessToken } = useAuth();
  const awsStreamingEnabled = live && process.env.NEXT_PUBLIC_SPEAKUP_AWS_STREAMING === "1";
  const [selected, setSelected] = useState<File | Blob | null>(null);
  const [filename, setFilename] = useState("");
  // A chosen file's length, once the preview has read it; never estimated.
  const [fileSeconds, setFileSeconds] = useState<number | null>(null);
  const actionsRef = useRef<HTMLDivElement>(null);
  // Keyboard focus. Stop, Discard and the dialogs remove the control that had
  // focus, which would drop it to the page; these say where it goes instead.
  const recordButtonRef = useRef<HTMLButtonElement>(null);
  const submitButtonRef = useRef<HTMLButtonElement>(null);
  const dialogTriggerRef = useRef<HTMLElement | null>(null);
  const keepTakeButtonRef = useRef<HTMLButtonElement>(null);
  const dialogOpenRef = useRef(false);
  const pendingFocusRef = useRef<"submit" | "record" | "trigger" | null>(null);
  const [recording, setRecording] = useState(false);
  const [paused, setPaused] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [resuming, setResuming] = useState(false);
  // Which "this deletes your take" question is open, if any.
  const [confirming, setConfirming] = useState<"record-again" | "discard" | "replace" | null>(null);
  // A chosen file waiting for confirmation before it replaces a recorded take.
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  // The take the page has accepted. Once saved, leaving no longer needs a warning.
  const [savedTake, setSavedTake] = useState<Blob | null>(null);
  const [doNotShowAgain, setDoNotShowAgain] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [paceHistory, setPaceHistory] = useState<PaceSample[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [errorKind, setErrorKind] = useState<RecorderErrorKind>("submit");
  // Show an error message and remember what kind of problem it was.
  const fail = (kind: RecorderErrorKind, message: string) => {
    setErrorKind(kind);
    setError(message);
  };
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const previewUrlRef = useRef<string | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const startedAtRef = useRef(0);
  const pausedAtRef = useRef<number | null>(null);
  const totalPausedMsRef = useRef(0);
  // Live microphone level. Only ever filled from the real audio stream.
  const [levels, setLevels] = useState<number[]>(silence);
  const [metering, setMetering] = useState(false);
  const audioContextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const [finalTranscript, setFinalTranscript] = useState("");
  const [interimTranscript, setInterimTranscript] = useState("");
  const transcriptRef = useRef("");
  const [transcriptNotice, setTranscriptNotice] = useState<string | null>(null);
  const recognitionRef = useRef<SpeechRecognitionSession | null>(null);
  const awsTranscriptRef = useRef<{
    abort: AbortController;
    controller?: LiveTranscriptionController;
  } | null>(null);
  const recordingActiveRef = useRef(false);
  const sessionBaseRef = useRef("");
  const latestFinalRef = useRef("");
  const restartTimerRef = useRef<number | null>(null);
  const transcriptionEnabledRef = useRef(false);
  const countdownTimerRef = useRef<number | null>(null);
  const pendingRef = useRef(false);
  // Each microphone request gets a number; cancelling bumps it, so a late answer is ignored.
  const openAttemptRef = useRef(0);
  // True once the microphone has been opening long enough that the permission prompt may be waiting.
  const [slowMicrophone, setSlowMicrophone] = useState(false);
  const mountedRef = useRef(true);
  const confirmationDialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => () => {
    awsTranscriptRef.current?.abort.abort();
    awsTranscriptRef.current?.controller?.abort();
    awsTranscriptRef.current = null;
  }, [user?.sub]);

  useEffect(() => {
    const dialog = confirmationDialogRef.current;
    if (!confirming || !dialog) return;
    dialog.showModal();
    // Start on the safe choice. showModal() would otherwise focus the first
    // control, which in Record again is the checkbox beside the destructive button.
    keepTakeButtonRef.current?.focus();
    return () => { if (dialog.open) dialog.close(); };
  }, [confirming]);

  useEffect(() => {
    if (!recording || paused) return;
    const timer = window.setInterval(() => {
      const seconds = activeSeconds();
      setElapsed(seconds);
      recordPaceSample(seconds, transcriptRef.current);
      if (seconds >= maxAudioDurationSeconds) recorderRef.current?.stop();
    }, 250);
    return () => window.clearInterval(timer);
  }, [maxAudioDurationSeconds, recording, paused]);

  const status: RecorderStatus = recording ? paused ? "paused" : "recording" : preparing || countdown !== null ? "countdown" : selected ? "ready" : "idle";
  useEffect(() => {
    onStatusChange?.(status);
  }, [onStatusChange, status]);
  useEffect(() => {
    onErrorChange?.(error ? { kind: errorKind, message: error } : null);
  }, [onErrorChange, error, errorKind]);

  useEffect(() => {
    const analyser = analyserRef.current;
    if (!recording || paused || !analyser) return;
    const samples = new Uint8Array(analyser.fftSize);
    const timer = window.setInterval(() => {
      // Stopping clears the meter straight away; a reading that lands just after must not redraw a bar.
      if (analyserRef.current !== analyser) return;
      analyser.getByteTimeDomainData(samples);
      let sum = 0;
      for (const sample of samples) sum += ((sample - 128) / 128) ** 2;
      const loudness = Math.min(1, Math.sqrt(sum / samples.length) * 4);
      setLevels((previous) => [...previous.slice(1), loudness]);
    }, METER_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [recording, paused]);

  function activeSeconds() {
    return Math.floor(((pausedAtRef.current ?? Date.now()) - startedAtRef.current - totalPausedMsRef.current) / 1000);
  }

  function stopMeter() {
    void audioContextRef.current?.close().catch(() => undefined);
    audioContextRef.current = null;
    analyserRef.current = null;
    setMetering(false);
    setLevels(silence());
  }

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      pendingRef.current = false;
      if (countdownTimerRef.current !== null) window.clearTimeout(countdownTimerRef.current);
      recordingActiveRef.current = false;
      if (restartTimerRef.current !== null) window.clearTimeout(restartTimerRef.current);
      try { recognitionRef.current?.stop(); } catch { /* Recognition may already have ended. */ }
      void audioContextRef.current?.close().catch(() => undefined);
      streamRef.current?.getTracks().forEach((track) => track.stop());
      if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
    };
  }, []);

  function clearTranscript() {
    awsTranscriptRef.current?.abort.abort();
    awsTranscriptRef.current?.controller?.abort();
    awsTranscriptRef.current = null;
    recognitionRef.current = null;
    transcriptRef.current = "";
    setFinalTranscript("");
    setInterimTranscript("");
    setTranscriptNotice(null);
    setPaceHistory([]);
    sessionBaseRef.current = "";
    latestFinalRef.current = "";
  }

  function recordPaceSample(second: number, transcript: string) {
    const wpm = liveFeedback(transcript, second).pace;
    if (wpm === null) return;
    setPaceHistory((previous) => {
      const last = previous.at(-1);
      if (last?.second === second && last.wpm === wpm) return previous;
      const sample = { second, wpm };
      return last?.second === second ? [...previous.slice(0, -1), sample] : [...previous, sample];
    });
  }

  function stopTranscription(flush = false) {
    recordingActiveRef.current = false;
    transcriptionEnabledRef.current = false;
    if (restartTimerRef.current !== null) window.clearTimeout(restartTimerRef.current);
    restartTimerRef.current = null;
    try { recognitionRef.current?.stop(); } catch { /* Recognition may already have ended. */ }
    const aws = awsTranscriptRef.current;
    if (!aws) return;
    if (flush && aws.controller) {
      void aws.controller.stop().catch(() => aws.controller?.abort());
    } else {
      awsTranscriptRef.current = null;
      aws.abort.abort();
      aws.controller?.abort();
    }
  }

  async function startAwsTranscription(mediaStream: MediaStream) {
    if (!user) {
      setTranscriptNotice("Sign in before recording to use the live transcript. You can still record and submit this take.");
      return;
    }
    const session: NonNullable<typeof awsTranscriptRef.current> = { abort: new AbortController() };
    awsTranscriptRef.current = session;
    const base = sessionBaseRef.current;
    const stillCurrent = () => awsTranscriptRef.current === session && !session.abort.signal.aborted;
    const unavailable = () => {
      if (stillCurrent()) {
        setTranscriptNotice("Live transcription is unavailable. You can still submit this recording for analysis.");
      }
    };
    setTranscriptNotice(NOTICE_CONNECTING);
    try {
      const accessToken = await getAccessToken();
      if (!stillCurrent()) return;
      if (!accessToken) {
        unavailable();
        return;
      }
      const controller = await startLiveTranscription({
        accessToken,
        mediaStream,
        signal: session.abort.signal,
        onError: unavailable,
        onStateChange: (state) => {
          if (state === "streaming" && stillCurrent()) setTranscriptNotice(null);
        },
        onSnapshot: ({ finalText, partialText }) => {
          if (!stillCurrent()) return;
          const combined = joinTranscript(base, finalText);
          latestFinalRef.current = combined;
          transcriptRef.current = joinTranscript(combined, partialText);
          setFinalTranscript(combined);
          setInterimTranscript(partialText);
          if (recordingActiveRef.current) recordPaceSample(activeSeconds(), transcriptRef.current);
        },
      });
      if (stillCurrent()) session.controller = controller;
      else controller.abort();
    } catch {
      unavailable();
    }
  }

  function startTranscription() {
    if (awsStreamingEnabled && streamRef.current) {
      void startAwsTranscription(streamRef.current);
      return;
    }
    const browser = window as SpeechRecognitionBrowser;
    const SpeechRecognitionClass = browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
    if (!SpeechRecognitionClass) {
      setTranscriptNotice(NOTICE_UNSUPPORTED);
      return;
    }
    let recognition: SpeechRecognitionSession;
    try {
      recognition = new SpeechRecognitionClass();
    } catch {
      setTranscriptNotice(NOTICE_UNAVAILABLE);
      return;
    }
    recognitionRef.current = recognition;
    transcriptionEnabledRef.current = true;
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = "en-US";
    recognition.onresult = (event) => {
      if (recognitionRef.current !== recognition) return;
      const finalParts: string[] = [];
      const interimParts: string[] = [];
      for (let index = 0; index < event.results.length; index += 1) {
        const result = event.results[index];
        (result.isFinal ? finalParts : interimParts).push(result[0].transcript);
      }
      const finalText = joinTranscript(sessionBaseRef.current, finalParts.join(" "));
      latestFinalRef.current = finalText;
      setFinalTranscript(finalText);
      const interimText = interimParts.join(" ").trim();
      setInterimTranscript(interimText);
      transcriptRef.current = joinTranscript(finalText, interimText);
      recordPaceSample(activeSeconds(), transcriptRef.current);
    };
    recognition.onerror = (event) => {
      if (recognitionRef.current !== recognition) return;
      if (!recordingActiveRef.current || event.error === "no-speech" || event.error === "aborted") return;
      transcriptionEnabledRef.current = false;
      setTranscriptNotice(NOTICE_STOPPED);
    };
    recognition.onend = () => {
      if (recognitionRef.current !== recognition) return;
      sessionBaseRef.current = latestFinalRef.current;
      setInterimTranscript("");
      transcriptRef.current = latestFinalRef.current;
      recordPaceSample(activeSeconds(), transcriptRef.current);
      if (!recordingActiveRef.current || !transcriptionEnabledRef.current) return;
      restartTimerRef.current = window.setTimeout(() => {
        restartTimerRef.current = null;
        if (!recordingActiveRef.current || !transcriptionEnabledRef.current) return;
        try {
          recognition.start();
        } catch {
          transcriptionEnabledRef.current = false;
          setTranscriptNotice(NOTICE_STOPPED);
        }
      }, 300);
    };
    try {
      recognition.start();
    } catch {
      transcriptionEnabledRef.current = false;
      setTranscriptNotice(NOTICE_UNAVAILABLE);
    }
  }

  function selectAudio(audio: File | Blob, name: string, keepTranscript = false) {
    if (!keepTranscript) clearTranscript();
    if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
    const url = URL.createObjectURL(audio);
    previewUrlRef.current = url;
    setPreviewUrl(url);
    setSelected(audio);
    setFilename(name);
    setFileSeconds(null);
    pendingFocusRef.current = "submit";
    if (!keepTranscript) setElapsed(0);
  }

  function validate(blob: Blob) {
    if (blob.size > maxAudioBytes) {
      fail("file", `That file is too large. Choose audio under ${Math.round(maxAudioBytes / 1024 / 1024)} MB.`);
      return false;
    }
    return true;
  }

  // The new file is checked before anything happens to the current audio, so a
  // cancelled picker or a rejected file leaves the take, its preview and its live
  // text exactly as they were.
  function chooseFile(file: File | null) {
    if (!file) return;
    if (!/^audio\/(wav|x-wav|mpeg|mp3|mp4|webm|ogg)$/.test(file.type) &&
        !/\.(wav|mp3|m4a|webm)$/i.test(file.name)) {
      fail("file", "Choose a WAV, MP3, M4A, or WebM audio file.");
      return;
    }
    if (!validate(file)) return;
    // A recorded take exists only in this tab, so replacing an unsaved one asks first.
    const unsavedRecording = selected !== null && !(selected instanceof File) && selected !== savedTake;
    if (unsavedRecording) {
      setPendingFile(file);
      openConfirmation("replace");
      return;
    }
    acceptFile(file);
  }

  function acceptFile(file: File) {
    setError(null);
    // selectAudio releases the previous preview only now, once the new file is accepted.
    selectAudio(file, file.name);
  }

  function openConfirmation(kind: "record-again" | "discard" | "replace") {
    dialogTriggerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialogOpenRef.current = true;
    setConfirming(kind);
  }

  // Keep this take, Escape or closing the dialog: nothing changes, and focus
  // goes back to whatever opened it. The dialog's own close event can arrive
  // after a confirmed choice, so it only counts while the dialog is open.
  function closeConfirmation() {
    if (!dialogOpenRef.current) return;
    dialogOpenRef.current = false;
    setConfirming(null);
    setPendingFile(null);
    pendingFocusRef.current = "trigger";
  }

  // A confirmed choice: close the dialog without restoring focus to its trigger.
  function endConfirmation() {
    dialogOpenRef.current = false;
    dialogTriggerRef.current = null;
    setConfirming(null);
    setPendingFile(null);
  }

  function confirmReplace() {
    const file = pendingFile;
    endConfirmation();
    if (file) acceptFile(file);
  }

  function createRecorder(stream: MediaStream, mimeType?: string) {
    const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    chunksRef.current = [];
    recorderRef.current = recorder;
    recorder.ondataavailable = (event) => event.data.size && chunksRef.current.push(event.data);
    recorder.onstop = () => {
      if (countdownTimerRef.current !== null) window.clearTimeout(countdownTimerRef.current);
      countdownTimerRef.current = null;
      pendingRef.current = false;
      setCountdown(null);
      setResuming(false);
      stopTranscription(true);
      setTranscriptNotice(afterStopNotice);
      const blob = new Blob(chunksRef.current, { type: recorder.mimeType || "audio/webm" });
      stream.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
      recorderRef.current = null;
      stopMeter();
      setRecording(false);
      setPaused(false);
      pausedAtRef.current = null;
      if (validate(blob)) {
        selectAudio(blob, `speakup-recording-${new Date().toISOString().replace(/[:.]/g, "-")}.${extensionFor(blob)}`, true);
      }
    };
    return recorder;
  }

  function startMeter(stream: MediaStream) {
    const AudioContextClass = window.AudioContext
      ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioContextClass) return;
    try {
      const context = new AudioContextClass();
      const analyser = context.createAnalyser();
      analyser.fftSize = 1024;
      context.createMediaStreamSource(stream).connect(analyser);
      audioContextRef.current = context;
      analyserRef.current = analyser;
      setMetering(true);
    } catch {
      audioContextRef.current = null;
      analyserRef.current = null;
    }
  }

  async function startRecording() {
    // The record button turns into Cancel while the microphone opens; focus stays on it.
    if (document.activeElement === recordButtonRef.current) pendingFocusRef.current = "record";
    if (pendingRef.current || recording) return;
    setError(null);
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
      fail("microphone", allowUpload ? "This browser does not support microphone recording. Upload an audio file instead." : "This browser does not support microphone recording. Try another browser.");
      return;
    }
    pendingRef.current = true;
    setPreparing(true);
    const attempt = ++openAttemptRef.current;
    let microphoneReady = false;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      microphoneReady = true;
      // Cancelled while the browser was asking, or the recorder went away: release the microphone.
      if (attempt !== openAttemptRef.current || !mountedRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      const mimeType = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"].find((type) =>
        MediaRecorder.isTypeSupported(type),
      );
      streamRef.current = stream;
      let chosenMimeType = mimeType;
      let recorder: MediaRecorder;
      try {
        recorder = createRecorder(stream, chosenMimeType);
      } catch (error) {
        if (!(error instanceof DOMException && error.name === "NotSupportedError" && mimeType)) throw error;
        chosenMimeType = undefined;
        recorder = createRecorder(stream);
      }
      setPreparing(false);
      setCountdown(3);
      const tick = (remaining: number) => {
        countdownTimerRef.current = window.setTimeout(() => {
          if (!pendingRef.current || !mountedRef.current) return;
          if (remaining > 1) {
            setCountdown(remaining - 1);
            tick(remaining - 1);
            return;
          }
          countdownTimerRef.current = null;
          setCountdown(null);
          let startError: unknown = null;
          try {
            recorder.start();
          } catch (error) {
            startError = error;
            if (error instanceof DOMException && error.name === "NotSupportedError" && chosenMimeType) {
              try {
                createRecorder(stream).start();
                startError = null;
              } catch (fallbackError) {
                startError = fallbackError;
              }
            }
          }
          if (startError) {
            stream.getTracks().forEach((track) => track.stop());
            streamRef.current = null;
            recorderRef.current = null;
            pendingRef.current = false;
            stopMeter();
            fail("microphone", recordingStartMessage(startError, allowUpload));
            return;
          }
          startedAtRef.current = Date.now();
          pausedAtRef.current = null;
          totalPausedMsRef.current = 0;
          setElapsed(0);
          setPaused(false);
          if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
          previewUrlRef.current = null;
          setPreviewUrl(null);
          setSelected(null);
          setFilename("");
          clearTranscript();
          startMeter(stream);
          recordingActiveRef.current = true;
          pendingRef.current = false;
          setRecording(true);
          startTranscription();
        }, 1000);
      };
      tick(3);
    } catch (error) {
      if (attempt !== openAttemptRef.current) return;
      streamRef.current?.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
      recorderRef.current = null;
      stopMeter();
      pendingRef.current = false;
      setPreparing(false);
      setCountdown(null);
      setRecording(false);
      fail("microphone", error instanceof DOMException || microphoneReady
        ? recordingStartMessage(error, allowUpload)
        : `Microphone access was unavailable. Check the browser permission${allowUpload ? " or upload a file instead" : " and try again"}.`);
    }
  }

  // After a few seconds of opening, the browser's permission prompt is probably waiting.
  useEffect(() => {
    if (!preparing) return;
    const timer = window.setTimeout(() => setSlowMicrophone(true), 4000);
    return () => {
      window.clearTimeout(timer);
      setSlowMicrophone(false);
    };
  }, [preparing]);

  // Backs out of a microphone request the person hasn't answered (or wants to abandon).
  function cancelOpening() {
    openAttemptRef.current += 1;
    pendingRef.current = false;
    setPreparing(false);
    pendingFocusRef.current = "record";
  }

  function stopRecording() {
    if (recorderRef.current?.state === "recording" || recorderRef.current?.state === "paused") recorderRef.current.stop();
  }

  function pauseRecording() {
    const recorder = recorderRef.current;
    if (recorder?.state !== "recording") return;
    try {
      recorder.pause();
    } catch {
      fail("control", "Recording could not be paused. Try again or stop this take.");
      return;
    }
    pausedAtRef.current = Date.now();
    setElapsed(activeSeconds());
    sessionBaseRef.current = transcriptRef.current;
    latestFinalRef.current = transcriptRef.current;
    setFinalTranscript(transcriptRef.current);
    setInterimTranscript("");
    stopTranscription();
    recognitionRef.current = null;
    stopMeter();
    setPaused(true);
  }

  function resumeRecording() {
    if (pendingRef.current || recorderRef.current?.state !== "paused") return;
    pendingRef.current = true;
    setResuming(true);
    setCountdown(3);
    const tick = (remaining: number) => {
      countdownTimerRef.current = window.setTimeout(() => {
        if (!pendingRef.current || !mountedRef.current) return;
        if (remaining > 1) {
          setCountdown(remaining - 1);
          tick(remaining - 1);
          return;
        }
        countdownTimerRef.current = null;
        pendingRef.current = false;
        setCountdown(null);
        setResuming(false);
        finishResume();
      }, 1000);
    };
    tick(3);
  }

  function finishResume() {
    const recorder = recorderRef.current;
    if (recorder?.state !== "paused") return;
    try {
      recorder.resume();
    } catch {
      fail("control", "Recording could not resume. You can stop and keep this take.");
      return;
    }
    totalPausedMsRef.current += Date.now() - (pausedAtRef.current ?? Date.now());
    pausedAtRef.current = null;
    setError(null);
    if (streamRef.current) startMeter(streamRef.current);
    recordingActiveRef.current = true;
    setPaused(false);
    startTranscription();
  }

  function cancelCountdown() {
    pendingRef.current = false;
    if (countdownTimerRef.current !== null) window.clearTimeout(countdownTimerRef.current);
    countdownTimerRef.current = null;
    setCountdown(null);
    // The countdown control goes away; with a take still here, its submit button takes focus.
    pendingFocusRef.current = selected ? "submit" : "record";
    if (recording && paused) {
      setResuming(false);
      return;
    }
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    recorderRef.current = null;
    stopMeter();
  }

  function requestRecordAgain() {
    try {
      if (window.localStorage.getItem(SKIP_RECORD_AGAIN_CONFIRMATION) === "true") {
        pendingFocusRef.current = "record";
        void startRecording();
        return;
      }
    } catch { /* Recording still works when browser storage is unavailable. */ }
    setDoNotShowAgain(false);
    openConfirmation("record-again");
  }

  function confirmNewRecording() {
    if (doNotShowAgain) {
      try { window.localStorage.setItem(SKIP_RECORD_AGAIN_CONFIRMATION, "true"); }
      catch { /* Keep the current choice for this attempt. */ }
    }
    endConfirmation();
    pendingFocusRef.current = "record";
    void startRecording();
  }

  // A recorded take exists only in this tab, so discarding it asks first.
  // A chosen file is still on the person's device, so it goes straight away.
  function requestDiscard() {
    if (selected instanceof File) {
      clearSelection();
      pendingFocusRef.current = "record";
    } else {
      openConfirmation("discard");
    }
  }

  function confirmDiscard() {
    endConfirmation();
    clearSelection();
    pendingFocusRef.current = "record";
  }

  function clearSelection() {
    if (submitting || pendingRef.current) return;
    if (recording) stopRecording();
    setSelected(null);
    if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
    previewUrlRef.current = null;
    setPreviewUrl(null);
    setFilename("");
    setElapsed(0);
    setError(null);
    clearTranscript();
  }

  async function submitSelection() {
    if (!selected || submitting || disabled || pendingRef.current) return;
    setError(null);
    setSubmitting(true);
    try {
      // Cancelled keeps the take, its warning and no error; only a confirmed save ends them.
      const result = await onSubmit(selected, filename);
      if (result === "saved") setSavedTake(selected);
      // Submit was disabled while waiting (for example behind sign-in), so focus fell to the page.
      else pendingFocusRef.current = "submit";
    } catch (submissionError) {
      fail("submit", submissionError instanceof Error ? submissionError.message : "The recording could not be created. Please try again.");
      // Submit was disabled while it ran; return focus to it so the next try is one key away.
      pendingFocusRef.current = "submit";
    } finally {
      setSubmitting(false);
    }
  }

  const recordedAudio = selected !== null && !(selected instanceof File);
  // Recording now, or holding a recorded take the page hasn't accepted yet.
  const unsavedTake = recording || countdown !== null || (recordedAudio && selected !== savedTake);

  // Leaving would drop the take: closing or reloading the tab, following a link,
  // or Back/Forward within the app. Back/Forward is caught through the
  // Navigation API where the browser offers it and marks the step cancellable;
  // elsewhere it behaves as before (leaving the site is still caught by beforeunload).
  useEffect(() => {
    if (!unsavedTake) return;
    const release = holdUnsavedRecording();
    const beforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    const followLink = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (!(link instanceof HTMLAnchorElement) || link.target === "_blank" || link.hasAttribute("download")) return;
      const next = new URL(link.href, window.location.href);
      if (next.origin === window.location.origin && next.pathname === window.location.pathname && next.search === window.location.search) return;
      if (window.confirm(UNSAVED_RECORDING_WARNING)) return;
      event.preventDefault();
      event.stopPropagation();
    };
    const traverse = (event: Event) => {
      const step = event as Event & { navigationType?: string };
      if (step.navigationType !== "traverse" || !step.cancelable) return;
      if (window.confirm(UNSAVED_RECORDING_WARNING)) return;
      step.preventDefault();
    };
    const navigationApi = (window as Window & { navigation?: EventTarget }).navigation;
    window.addEventListener("beforeunload", beforeUnload);
    // Capture runs before Next's Link handler, so a declined prompt stops client navigation too.
    document.addEventListener("click", followLink, true);
    navigationApi?.addEventListener("navigate", traverse);
    return () => {
      release();
      window.removeEventListener("beforeunload", beforeUnload);
      document.removeEventListener("click", followLink, true);
      navigationApi?.removeEventListener("navigate", traverse);
    };
  }, [unsavedTake]);

  useEffect(() => {
    const pending = pendingFocusRef.current;
    if (!pending) return;
    const target = pending === "submit" ? submitButtonRef.current : pending === "record" ? recordButtonRef.current : dialogTriggerRef.current;
    if (pending === "trigger" && !target?.isConnected) {
      pendingFocusRef.current = null;
      return;
    }
    if (!target || (target instanceof HTMLButtonElement && target.disabled)) return;
    pendingFocusRef.current = null;
    if (pending === "trigger") dialogTriggerRef.current = null;
    target.focus({ preventScroll: true });
  });

  // After Stop, or after choosing a file, bring the preview and submit button into view.
  useEffect(() => {
    if (!previewUrl) return;
    const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    actionsRef.current?.scrollIntoView?.({ block: "nearest", behavior: reducedMotion ? "auto" : "smooth" });
  }, [previewUrl]);

  const maxMegabytes = Math.round(maxAudioBytes / 1024 / 1024);
  const hint = "text-sm text-muted on-dark:text-cream/80";
  const feedback = liveFeedback(joinTranscript(finalTranscript, interimTranscript), elapsed);
  const paceText = feedback.pace === null ? recording ? "Collecting speech…" : "Not enough speech to estimate pace" : feedback.pace < 135 ? "Below target pace" : feedback.pace > 155 ? "Above target pace" : "Within target pace";
  const pacePosition = feedback.pace === null ? 0 : Math.max(0, Math.min(100, ((feedback.pace - 80) / 120) * 100));
  const paceMarkerColor = paceColors[feedback.pace !== null && feedback.pace > 155 ? "above" : feedback.pace !== null && feedback.pace >= 135 ? "target" : "below"].marker;

  // Audio is ready to submit: a finished recording or a chosen file, with nothing in progress.
  const readyLayout = selected !== null && !recording && countdown === null && !preparing;
  const showLivePanels = Boolean(recording || finalTranscript || interimTranscript || transcriptNotice);
  const statusText = recording
    ? `${paused ? "PAUSED" : "RECORDING"} ${formatDuration(elapsed)} / ${formatDuration(maxAudioDurationSeconds)}`
    : preparing ? (slowMicrophone ? "WAITING FOR MICROPHONE PERMISSION · Check your browser’s prompt, or Cancel" : "OPENING MICROPHONE")
    : recordedAudio ? `RECORDED · ${formatDuration(elapsed)}`
    : selected ? `SELECTED · ${filename}${fileSeconds !== null ? ` · ${formatDuration(fileSeconds)}` : ""}`
    : live ? "READY TO RECORD · Nothing is saved until you submit" : "DEMO ONLY · Nothing is sent to AWS";

  const livePanels = (withNotice: boolean) => (
        <section className="flex min-w-0 flex-col gap-3" aria-label="Live transcript">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-display text-xl font-bold text-ink on-dark:text-cream">Transcript</h3>
            <span className="rounded-lg border-2 border-line px-2.5 py-1 font-mono text-xs text-teal on-dark:border-night-line on-dark:text-mint">
              {paused ? "PAUSED" : recording ? "LIVE" : "RECORDED"}
            </span>
          </div>
          <div className="overflow-hidden rounded-lg border-2 border-line on-dark:border-night-line">
            <div className="flex min-h-28 flex-col gap-2 bg-pale px-4 py-3 sm:flex-row sm:gap-4 on-dark:bg-night-soft">
              <span className="w-24 shrink-0 pt-1 font-mono text-xs text-rust on-dark:text-amber">
                {formatDuration(elapsed)} · {paused ? "PAUSED" : recording ? "LIVE" : "CAPTURED"}
              </span>
              <p className="min-w-0 whitespace-pre-wrap text-[17px] leading-relaxed text-ink on-dark:text-cream" aria-live="polite">
                {finalTranscript || interimTranscript ? <>{finalTranscript}{finalTranscript && interimTranscript ? " " : ""}<span className="text-muted on-dark:text-cream/65">{interimTranscript}</span></> : paused ? "Recording paused." : recording ? "Listening for speech…" : "No live words were captured."}
              </p>
            </div>
          </div>
          <div className="rounded-xl border-2 border-line bg-pale p-4 on-dark:border-night-line on-dark:bg-night-soft" aria-label="Live speaking pace">
            <p className="font-mono text-xs uppercase text-teal on-dark:text-mint">Speaking pace · live estimate</p>
            <div className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <p className="text-3xl font-bold text-ink tabular-nums on-dark:text-cream" aria-label={feedback.pace === null ? "Pace estimate unavailable" : `Estimated pace ${feedback.pace} words per minute`}>{feedback.pace ?? "—"} <span className="font-sans text-sm font-normal">WPM</span></p>
              <p className="text-sm text-teal on-dark:text-mint" aria-live="polite">{paceText}</p>
              {feedback.pace !== null && elapsed < 15 && <span className="rounded-full border border-rust/50 px-2 py-0.5 font-mono text-xs text-rust on-dark:border-amber/50 on-dark:text-amber">EARLY ESTIMATE</span>}
            </div>
            <div className="mt-5 px-2" role="img" aria-label={feedback.pace === null ? "Pace scale from 80 to 200 words per minute; target is 135 to 155; waiting for an estimate" : `Pace scale from 80 to 200 words per minute; target is 135 to 155; current estimate is ${feedback.pace}`}>
              <div className="relative h-4 rounded-full bg-line on-dark:bg-night-line">
                <span className="absolute inset-y-0 rounded-full bg-teal/60 on-dark:bg-mint/70" style={{ left: "45.83%", width: "16.67%" }} />
                {feedback.pace !== null && <span className={`absolute top-1/2 size-5 -translate-x-1/2 -translate-y-1/2 rounded-full border-[3px] border-pale ring-2 on-dark:border-night-soft ${paceMarkerColor}`} style={{ left: `${pacePosition}%` }} />}
              </div>
              <div className="relative mt-2 h-4 font-mono text-xs text-muted on-dark:text-mint/80" aria-hidden="true"><span className="absolute left-0">80</span><span className="absolute -translate-x-1/2" style={{ left: "45.83%" }}>135</span><span className="absolute -translate-x-1/2" style={{ left: "62.5%" }}>155</span><span className="absolute right-0">200+</span></div>
              <div className="mt-2 flex justify-between text-xs text-teal on-dark:text-mint" aria-hidden="true"><span>Slower</span><span>Target 135–155 WPM</span><span>Faster</span></div>
            </div>
            <PaceTrend samples={paceHistory} />
          </div>
          {withNotice && transcriptNotice && <p className="text-sm text-rust on-dark:text-amber" role="status">{transcriptNotice}</p>}
          <p className="text-xs text-muted on-dark:text-cream/70">This pace estimate includes words still changing in your browser. Your scored review uses the submitted audio.</p>
        </section>
  );

  return (
    <section data-tour="recorder" className="flex w-full flex-col gap-5" aria-label={live ? "Recording upload" : "Demo recording upload"}>
      {/* Each control sits with the limits that apply to it. Once audio is ready,
          these move below the preview as secondary actions. */}
      {!selected && !recording && !preparing && countdown === null && <div className="max-w-xl space-y-1 text-sm text-muted on-dark:text-cream/85">
        <p>For scores, aim to speak for 90–110 seconds. Shorter recordings still get a transcript and measurements.</p>
        <p>Scores require at least 60 seconds of measured speaking time, excluding detected pauses. The recording timer includes pauses.</p>
        {!live && <p>In this sample-data demo, new audio gets simulated analysis.</p>}
        <p data-testid="processing-disclosure">
          {awsStreamingEnabled
            ? "While you record, the live transcript streams your audio to Amazon Transcribe. "
            : "While you record, the live transcript uses your browser’s speech recognition, which may send audio to your browser’s provider (for example, Google in Chrome). "}
          {live
            ? "Score Audio uploads your recording to SpeakUp’s cloud storage on AWS for transcription, measurements and AI-generated coaching. "
            : "Demo audio stays in this browser. "}
          Only use recordings you have permission to share.{" "}
          <Link href="/privacy" className="underline decoration-1 underline-offset-2">Privacy notice</Link>
        </p>
      </div>}
      {!readyLayout && <div className={`grid gap-x-8 gap-y-5 ${allowUpload ? "sm:grid-cols-2" : ""}`}>
        <div className="flex flex-wrap items-start gap-2">
          {/* While the microphone opens this same button becomes Cancel, so it keeps focus
              and offers a way out if the browser's permission prompt goes unanswered. */}
          <button ref={recordButtonRef} type="button" data-tour="record" className={`${buttonClass("accent")}`} disabled={submitting || disabled} onClick={preparing ? cancelOpening : recording ? stopRecording : countdown !== null ? cancelCountdown : startRecording}>
            {preparing ? "Cancel microphone" : recording ? <><Icon name="stop" />Stop recording</> : countdown !== null ? "Cancel countdown" : <><Icon name="record" />Record audio</>}
          </button>
          {recording && <button type="button" className={buttonClass("secondary")} disabled={submitting || disabled} onClick={resuming ? cancelCountdown : paused ? resumeRecording : pauseRecording}>{resuming ? "Cancel countdown" : paused ? <><Icon name="play" />Resume recording</> : <><Icon name="pause" />Pause recording</>}</button>}
        </div>
        {allowUpload && <div className="flex flex-col items-start gap-2">
          <label data-tour="upload" className={`${buttonClass("secondary")} has-[input:disabled]:cursor-not-allowed has-[input:disabled]:opacity-55`}>
            <Icon name="upload" />Upload audio
            <input
              type="file"
              accept=".wav,.mp3,.m4a,.webm,audio/*"
              className="sr-only"
              disabled={recording || preparing || countdown !== null || submitting || disabled}
              onChange={(event) => {
                chooseFile(event.target.files?.[0] ?? null);
                event.target.value = "";
              }}
            />
          </label>
          <p className={hint}>WAV, MP3, M4A or WebM, up to {maxMegabytes} MB.</p>
        </div>}
      </div>}
      {/* Before audio is ready, an error sits right under the control that caused it. */}
      {!readyLayout && error && <p className="text-sm font-semibold text-rust on-dark:text-amber" role="alert">{error}</p>}

      {awsStreamingEnabled && user && (
        <p className={hint}>While you record, Amazon Transcribe receives microphone audio for live text and pace.</p>
      )}

      {confirming && (
        <dialog ref={confirmationDialogRef} onClose={closeConfirmation} onCancel={closeConfirmation} aria-labelledby="confirm-take-title" aria-describedby="confirm-take-description" data-surface="dark" className="frame-panel m-auto w-[min(92vw,28rem)] rounded-xl p-6 shadow-xl backdrop:bg-night/70">
          <h3 id="confirm-take-title" className="font-display text-2xl font-bold">{confirming === "discard" ? "Discard this recording?" : confirming === "replace" ? "Replace this recording?" : "Record again?"}</h3>
          <p id="confirm-take-description" className="mt-2 text-[15px] text-cream/85">
            {confirming === "discard" ? "Your recording will be deleted from this page and cannot be recovered."
              : confirming === "replace" ? `Your recording will be replaced by ${pendingFile?.name ?? "the chosen file"} and cannot be recovered.`
              : "Your current recording will be replaced when the new recording starts and cannot be recovered."}
          </p>
          {confirming === "record-again" && (
            <label className="mt-5 flex min-h-11 w-fit items-center gap-2 text-sm text-cream/85">
              <input type="checkbox" checked={doNotShowAgain} onChange={(event) => setDoNotShowAgain(event.target.checked)} className="size-4 accent-amber" />
              Don’t show again
            </label>
          )}
          {/* Keeping the take is the safe, highlighted choice; the irreversible one is quieter. Stacked on phones. */}
          <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:justify-end [&>button]:w-full sm:[&>button]:w-auto">
            <button ref={keepTakeButtonRef} type="button" className={buttonClass("primary")} onClick={closeConfirmation}>Keep this take</button>
            {confirming === "discard"
              ? <button type="button" className={buttonClass("quiet")} onClick={confirmDiscard}>Discard recording</button>
              : confirming === "replace"
                ? <button type="button" className={buttonClass("quiet")} onClick={confirmReplace}>Replace recording</button>
                : <button type="button" className={buttonClass("quiet")} onClick={confirmNewRecording}>Record again</button>}
          </div>
        </dialog>
      )}

      {countdown !== null && (
        <div className="flex items-center gap-4 rounded-lg border-2 border-amber bg-pale px-5 py-4 text-ink on-dark:bg-night-soft on-dark:text-cream" role="status" aria-live="assertive">
          <span className="font-display text-6xl font-bold text-rust on-dark:text-amber" aria-hidden="true">{countdown}</span>
          <span>Recording {resuming ? "resumes" : "starts"} in {countdown}…</span>
        </div>
      )}

      {/* The meter only means something before and during recording, and it is
          flat until a real microphone stream feeds it. */}
      {!readyLayout && (
        <div>
          <div className="flex h-12 items-center gap-[3px]" aria-hidden="true" data-testid="microphone-level-meter">
            {levels.map((level, index) => (
              <span
                key={index}
                className={`min-h-1 flex-1 rounded-full ${metering ? "bg-teal on-dark:bg-mint" : "bg-line on-dark:bg-night-line"}`}
                style={{ height: `${Math.round(level * 100)}%` }}
              />
            ))}
          </div>
        </div>
      )}
      {/* With nothing recorded or chosen, an error replaces the "ready" line instead of contradicting it. */}
      {countdown === null && !(error && !selected && !recording && !preparing) && <p data-tour="recorder-status" className="flex items-center gap-2 font-mono text-sm text-teal on-dark:text-mint" aria-live="polite">
        {recording && !paused && <span aria-hidden="true" className="recording-dot size-2.5 shrink-0 rounded-full bg-[#ff6b5e]" />}
        <span>{statusText}</span>
      </p>}
      {readyLayout && error && <p className="text-sm font-semibold text-rust on-dark:text-amber" role="alert">{error}</p>}

      {/* Ready: the take, then the one main action, then the ways to change it. */}
      {selected && (
        <div ref={actionsRef} className="flex flex-col gap-4">
          {previewUrl && <audio controls src={previewUrl} className="w-full" aria-label="Preview selected audio" onLoadedMetadata={(event) => {
            const seconds = event.currentTarget.duration;
            if (selected instanceof File && Number.isFinite(seconds)) setFileSeconds(seconds);
          }} />}
          {readyLayout && <p className={hint}>{live ? "Score Audio uploads this recording for a transcript, measurements and feedback. Scores require at least 60 seconds of measured speaking time, excluding detected pauses." : "Demo only. Nothing is sent to AWS."}</p>}
          <div className="flex flex-wrap gap-3">
            <button ref={submitButtonRef} type="button" className={buttonClass("primary")} disabled={submitting || disabled || preparing || countdown !== null} onClick={submitSelection}>
              {submitting ? "Saving…" : submitLabel}
            </button>
          </div>
          {readyLayout && (
            <div className="flex flex-wrap gap-3">
              <button type="button" className={buttonClass("secondary")} disabled={submitting || disabled} onClick={recordedAudio ? requestRecordAgain : startRecording}>
                {recordedAudio ? <><Icon name="record" />Record again</> : <><Icon name="record" />Record instead</>}
              </button>
              {allowUpload && (
                <label className={`${buttonClass("secondary")} has-[input:disabled]:cursor-not-allowed has-[input:disabled]:opacity-55`}>
                  <Icon name="upload" />Replace audio
                  <input
                    type="file"
                    accept=".wav,.mp3,.m4a,.webm,audio/*"
                    className="sr-only"
                    disabled={recording || preparing || countdown !== null || submitting || disabled}
                    onChange={(event) => {
                      chooseFile(event.target.files?.[0] ?? null);
                      event.target.value = "";
                    }}
                  />
                </label>
              )}
              <button type="button" className={buttonClass("secondary")} disabled={submitting || disabled} onClick={requestDiscard}>
                Discard
              </button>
            </div>
          )}
        </div>
      )}

      {/* While recording the live text and pace stay open; afterwards they fold away
          below the actions, since the scored review uses the submitted audio. */}
      {showLivePanels && (recording ? livePanels(true) : (
        <>
          {transcriptNotice && <p className="text-sm text-rust on-dark:text-amber" role="status">{transcriptNotice}</p>}
          <details className="rounded-xl border-2 border-line px-4 py-3 on-dark:border-night-line">
            <summary className="min-h-11 cursor-pointer content-center font-semibold text-ink on-dark:text-cream">Live transcript and pace estimate</summary>
            <div className="mt-3">{livePanels(false)}</div>
          </details>
        </>
      ))}
    </section>
  );
}
