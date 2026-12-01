"use client";

// Playback controls with timestamped markers on the timeline. The <audio>
// element's currentTime is the one playback clock: the time display, the
// progress bar, the markers and (through onTimeChange) the transcript all read it.

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { clusterMoments, momentKindLabels, nextMoment, replayStart, type MomentCluster, type MomentKind, type ReviewMoment } from "@/lib/markers";

export type { ReviewMoment } from "@/lib/markers";

// Marker colours, shared with the legend and the transcript highlights.
const kindColour: Record<MomentKind, string> = {
  filler: "bg-rose",
  pause: "bg-amber",
  improve: "bg-mint",
  strength: "bg-mint",
};
// Used before the track has been measured (and in tests, which have no layout).
const FALLBACK_TRACK_WIDTH = 640;

type AudioReviewPlayerProps = {
  audioUrl?: string;
  seekRequest?: { seconds: number };
  // The analysis's first-to-last-word span. It only lays out the markers until
  // the audio reports its own length; it is never shown as, or used as, the
  // file's length, which is usually longer.
  durationSeconds?: number;
  moments: ReviewMoment[];
  onTimeChange?: (seconds: number) => void;
  onMomentSelect?: (moment: ReviewMoment) => void;
  // Called when the audio file can't be loaded, so the page can stop offering
  // transcript seeking too.
  onLoadError?: () => void;
  // What to say while there is no audio to play. The default fits local sample
  // data; signed-in pages say whether the audio is loading or failed.
  unavailableMessage?: string;
};

// play() also rejects when a pause or another seek interrupts it (AbortError).
// Only a real refusal, such as the browser blocking autoplay, is worth reporting.
const interrupted = (error: unknown) => error instanceof DOMException && error.name === "AbortError";

// Seconds moved by each key on the position slider.
const KEY_STEPS: Record<string, number> = { ArrowRight: 5, ArrowUp: 5, ArrowLeft: -5, ArrowDown: -5, PageUp: 30, PageDown: -30 };

function formatClock(seconds: number) {
  const safeSeconds = Number.isFinite(seconds) && seconds >= 0 ? seconds : 0;
  const minutes = Math.floor(safeSeconds / 60);
  const remainder = Math.floor(safeSeconds % 60);
  return `${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`;
}

export function AudioReviewPlayer({
  audioUrl,
  seekRequest,
  durationSeconds = 0,
  moments,
  onTimeChange,
  onMomentSelect,
  onLoadError,
  unavailableMessage = "Audio preview unavailable in demo data.",
}: AudioReviewPlayerProps) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  // The audio's own length, once the element reports a finite one; null until then.
  const [duration, setDuration] = useState<number | null>(null);
  const [error, setError] = useState<string>();
  const [loadFailed, setLoadFailed] = useState(false);
  // The moment last chosen from the timeline or the step buttons.
  const [selected, setSelected] = useState<ReviewMoment>();
  const trackRef = useRef<HTMLDivElement>(null);
  const [trackWidth, setTrackWidth] = useState(0);

  useEffect(() => {
    const track = trackRef.current;
    if (!track || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => setTrackWidth(entry.contentRect.width));
    observer.observe(track);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    const updateTime = () => {
      setCurrentTime(audio.currentTime);
      onTimeChange?.(audio.currentTime);
    };
    const updateDuration = () => {
      if (Number.isFinite(audio.duration)) setDuration(audio.duration);
    };
    const stopPlaying = () => setPlaying(false);
    // The browser can pause or resume without going through the Play button
    // (media keys, headphones, another tab taking over sound), so the button
    // follows the element instead of assuming its last click still holds.
    const startPlaying = () => setPlaying(true);
    const resetForNewSource = () => {
      setCurrentTime(0);
      setDuration(null);
      setPlaying(false);
      setError(undefined);
      setLoadFailed(false);
    };
    const handleError = () => {
      setPlaying(false);
      setLoadFailed(true);
      setError("This recording could not be loaded.");
      onLoadError?.();
    };

    audio.addEventListener("timeupdate", updateTime);
    audio.addEventListener("loadstart", resetForNewSource);
    audio.addEventListener("loadedmetadata", updateDuration);
    audio.addEventListener("durationchange", updateDuration);
    audio.addEventListener("ended", stopPlaying);
    audio.addEventListener("play", startPlaying);
    audio.addEventListener("pause", stopPlaying);
    audio.addEventListener("error", handleError);

    return () => {
      audio.removeEventListener("timeupdate", updateTime);
      audio.removeEventListener("loadstart", resetForNewSource);
      audio.removeEventListener("loadedmetadata", updateDuration);
      audio.removeEventListener("durationchange", updateDuration);
      audio.removeEventListener("ended", stopPlaying);
      audio.removeEventListener("play", startPlaying);
      audio.removeEventListener("pause", stopPlaying);
      audio.removeEventListener("error", handleError);
    };
  }, [audioUrl, onTimeChange, onLoadError]);

  // Stop playback only when the source changes or the player goes away. Pausing
  // in the effect above also fired when an unrelated prop changed (such as the
  // measured duration arriving), which cut off playback a moment after it began.
  useEffect(() => {
    const audio = audioRef.current;
    return () => audio?.pause();
  }, [audioUrl]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !audioUrl || !seekRequest || loadFailed) return;
    const seconds = Math.max(0, seekRequest.seconds);
    audio.currentTime = seconds;
    onTimeChange?.(seconds);
    audio.play().then(() => setPlaying(true)).catch((playError) => {
      if (!interrupted(playError)) setError("Playback was blocked. Press play again to retry.");
    });
  }, [seekRequest, audioUrl, onTimeChange, loadFailed]);

  const seek = (seconds: number) => {
    const audio = audioRef.current;
    if (!audio || !audioUrl) return;
    // Without a known length, let the browser limit the seek rather than guessing an end.
    const nextTime = duration === null ? Math.max(seconds, 0) : Math.min(Math.max(seconds, 0), duration);
    audio.currentTime = nextTime;
    setCurrentTime(nextTime);
    onTimeChange?.(nextTime);
  };

  // The slider's fine step keeps dragging smooth, but one arrow press would move only
  // 10 ms, so the keys below seek by KEY_STEPS instead. Home and End stay with the browser.
  const seekByKey = (event: KeyboardEvent<HTMLInputElement>) => {
    const step = KEY_STEPS[event.key];
    const audio = audioRef.current;
    if (step === undefined || !audio) return;
    event.preventDefault();
    seek(audio.currentTime + step);
  };

  const togglePlayback = async () => {
    const audio = audioRef.current;
    if (!audio || !audioUrl) return;
    setError(undefined);
    if (audio.paused) {
      try {
        await audio.play();
        setPlaying(true);
      } catch (playError) {
        setPlaying(false);
        if (!interrupted(playError)) setError("Playback was blocked. Press play again to retry.");
      }
    } else {
      audio.pause();
      setPlaying(false);
    }
  };

  const unavailable = !audioUrl || loadFailed;
  const max = duration ?? 0;
  // Without a known length (no audio yet), size the timeline to the last moment
  // so coaching moments stay selectable.
  const timelineLength = max > 0 ? max : Math.max(durationSeconds, ...moments.map((moment) => (moment.end ?? moment.at) + 1));
  const clusters = useMemo(
    () => clusterMoments(moments, timelineLength, trackWidth || FALLBACK_TRACK_WIDTH),
    [moments, timelineLength, trackWidth],
  );
  const kinds = new Set(moments.map((moment) => moment.kind ?? "improve"));
  // A pause is played from the word before it, so right after choosing one the
  // playhead sits ahead of it. Step from the pause itself until it is reached,
  // otherwise Next would keep landing on the same pause.
  const leadingInto = selected && currentTime < selected.at && currentTime >= replayStart(selected) - 0.25 ? selected : undefined;
  const stepFrom = leadingInto ? leadingInto.at : currentTime;
  const previous = nextMoment(moments, stepFrom, -1);
  const next = nextMoment(moments, stepFrom, 1);

  const selectMoment = (moment: ReviewMoment) => {
    if (!unavailable) {
      seek(replayStart(moment));
      setSelected(moment);
      const audio = audioRef.current;
      audio?.play().then(() => setPlaying(true)).catch((playError) => {
        if (!interrupted(playError)) setError("Playback was blocked. Press play again to retry.");
      });
    }
    onMomentSelect?.(moment);
  };

  const clusterLabel = (cluster: MomentCluster) => {
    const [first] = cluster.moments;
    const describe = (moment: ReviewMoment) => `${moment.label}${moment.text ? ` · ${moment.text}` : ""}`;
    if (cluster.moments.length === 1) return `${formatClock(first.at)} · ${describe(first)}`;
    return `${formatClock(first.at)} · ${cluster.moments.length} moments: ${cluster.moments.map(describe).join(", ")}`;
  };

  const isNow = (cluster: MomentCluster) => !unavailable && cluster.moments.some((moment) =>
    currentTime >= moment.at - 0.3 && currentTime <= (moment.end ?? moment.at) + 0.3);

  return (
    <div className="flex w-full flex-col gap-4" aria-label="Audio review player">
      {audioUrl && <audio ref={audioRef} src={audioUrl} preload="metadata" />}
      <div className="flex flex-wrap items-center gap-4">
        <button
          type="button"
          className="btn inline-flex min-h-11 min-w-24 cursor-pointer items-center justify-center rounded-xl border-2 border-outline bg-amber px-5 text-sm font-semibold text-night"
          onClick={togglePlayback}
          disabled={unavailable}
          aria-label={playing ? "Pause recording" : "Play recording"}
        >
          {playing ? "Pause" : "Play"}
        </button>
        <span className="font-mono text-sm text-mint" aria-live="polite">
          {formatClock(currentTime)} / {duration === null ? "--:--" : formatClock(duration)}
        </span>
        {unavailable && !loadFailed && <span className="text-sm text-mint">{unavailableMessage}</span>}
      </div>
      <div className="flex flex-col gap-1">
        {/* Inset by half the slider thumb so markers line up with thumb positions. */}
        <div ref={trackRef} className="relative mx-2 h-8" role="group" aria-label="Recording moments">
          {clusters.map((cluster) => {
            const [first] = cluster.moments;
            const count = cluster.moments.length;
            const now = isNow(cluster);
            return (
              <button
                type="button"
                key={`${first.id ?? first.label}-${first.at}`}
                style={{ left: cluster.percent < 5 ? "12px" : cluster.percent > 95 ? "calc(100% - 12px)" : `${cluster.percent}%` }}
                className="marker absolute bottom-0 flex h-8 w-6 -translate-x-1/2 cursor-pointer items-end justify-center rounded-lg disabled:cursor-not-allowed disabled:opacity-50"
                onClick={() => selectMoment(first)}
                disabled={unavailable && !cluster.moments.some((moment) => moment.observation)}
                aria-label={clusterLabel(cluster)}
                title={clusterLabel(cluster)}
              >
                {count > 1 && (
                  <span aria-hidden="true" className="absolute top-0 font-mono text-xs leading-none text-cream">{count}</span>
                )}
                <span
                  aria-hidden="true"
                  data-now={now}
                  className={`marker-bar block w-1.5 rounded-full ${kindColour[first.kind ?? "improve"]} ${count > 1 ? "h-4" : "h-3"} ${
                    now ? "ring-2 ring-cream" : ""
                  }`}
                />
              </button>
            );
          })}
        </div>
        <input
          type="range"
          min={0}
          max={max || 1}
          step={0.01}
          value={Math.min(currentTime, max || 1)}
          onChange={(event) => seek(Number(event.target.value))}
          onKeyDown={seekByKey}
          disabled={unavailable || !max}
          aria-label="Recording position"
          aria-valuetext={`${formatClock(Math.min(currentTime, max || currentTime))} of ${duration === null ? "unknown length" : formatClock(duration)}`}
          className="w-full accent-amber disabled:opacity-50"
        />
      </div>
      {error && <p className="text-sm text-amber" role="alert">{error}</p>}
      {moments.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <ul className="flex flex-wrap gap-x-4 gap-y-1 font-mono text-xs text-mint" aria-label="Marker legend">
            {(["filler", "pause", "improve"] as const)
              .filter((kind) => kinds.has(kind) || (kind === "improve" && kinds.has("strength")))
              .map((kind) => (
                <li key={kind} className="flex items-center gap-1.5">
                  <span aria-hidden="true" className={`inline-block h-3 w-1.5 rounded-full ${kindColour[kind]}`} />
                  {kind === "improve" ? "Coaching moment" : momentKindLabels[kind]}
                </li>
              ))}
            {/* The small number above a marker is otherwise unexplained. */}
            {clusters.some((cluster) => cluster.moments.length > 1) && (
              <li>Numbers above markers count moments close together</li>
            )}
          </ul>
          <div className="flex gap-2">
            {([["Previous moment", "← Previous", previous], ["Next moment", "Next →", next]] as const).map(([label, text, target]) => (
              <button
                key={label}
                type="button"
                aria-label={label}
                disabled={unavailable || !target}
                onClick={() => target && selectMoment(target)}
                className="press min-h-9 cursor-pointer rounded-lg border-2 border-night-line px-3 font-mono text-xs text-mint hover:border-mint disabled:cursor-not-allowed disabled:opacity-40"
              >
                {text}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
