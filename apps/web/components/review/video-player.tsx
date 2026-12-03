"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Maximize,
  Minimize,
  Pause,
  Play,
  Volume2,
  VolumeX,
  ChevronUp,
  ChevronRight,
  Check,
  Repeat,
  Columns2,
  Rows2,
  Layers,
  FlipHorizontal2,
  MoreHorizontal,
} from "lucide-react";
import { cn, formatTime, formatTimecode, formatFrames } from "@/lib/utils";
import { renderedMediaBox } from "@/lib/media-frame";
import { api } from "@/lib/api";
import { useReviewStore, type TimeFormat } from "@/stores/review-store";
import { useVideoPlayer } from "@/hooks/use-video-player";
import { useHlsVideo } from "@/hooks/use-hls-video";
import { useMediaQuery, MEDIA_SM } from "@/hooks/use-media-query";
import { useReview } from "./review-provider";
import { ProgressBar } from "./progress-bar";
import { ImmersiveView } from "./immersive-view";
import { PROJECTIONS, loadProjection, saveProjection, type Projection } from "@/lib/immersive";
import type { Comment, MediaFile } from "@/types";

const PROJECTION_ORDER: Projection[] = ["flat", ...(Object.keys(PROJECTIONS) as Projection[])];
const projectionLabel = (p: Projection) => (p === "flat" ? "Flat" : PROJECTIONS[p].label);

// ─── Types ────────────────────────────────────────────────────────────────────

interface StreamUrlResponse {
  url: string;
}

interface VideoPlayerProps {
  assetId: string;
  comments?: Comment[];
  overlay?: React.ReactNode;
  className?: string;
  /** Pre-fetched stream URL (for share mode — skips authenticated API call) */
  initialStreamUrl?: string | null;
  /** Version ID to compare against (renders split layout with shared controls) */
  compareVersionId?: string | null;
  /** Version numbers shown as labels in split-screen compare mode */
  currentVersionNumber?: number | null;
  compareVersionNumber?: number | null;
  /** Comments for the compare version — shown in progress bar when compare is the audio source */
  compareComments?: Comment[];
  /** Called whenever the audio source toggles between 'primary' and 'compare' */
  onAudioSourceChange?: (source: 'primary' | 'compare') => void;
  /** Whether the viewer may save the projection (360°, 180°…) as the version's default for everyone. */
  canSetProjection?: boolean;
}

// ─── Video frame constraint ──────────────────────────────────────────────────

/**
 * Wraps children so they are positioned exactly over the visible video frame,
 * excluding the black letterbox bars created by object-contain.
 *
 * Exported for the compare overlay: annotations are AUTHORED inside this
 * constraint (video-frame coordinates), so any viewer that renders them must
 * mount the overlay in the same space.
 */
export function VideoFrameConstraint({
  videoRef,
  children,
}: {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  children: React.ReactNode;
}) {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const [style, setStyle] = useState<React.CSSProperties>({});

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    const calc = () => {
      // Measured from the element's own box, exactly like the image constraint.
      // The main player's <video> is `w-full h-full object-contain`, so its box
      // IS the container and this reduces to fitting against the container. The
      // compare panes use `max-h-full max-w-full`, where the element only ever
      // shrinks and so already hugs the picture — deriving the fit from the
      // container there would upscale the box and misplace every annotation.
      const box = renderedMediaBox({
        naturalWidth: video.videoWidth,
        naturalHeight: video.videoHeight,
        elementWidth: video.offsetWidth,
        elementHeight: video.offsetHeight,
        offsetLeft: video.offsetLeft,
        offsetTop: video.offsetTop,
      });

      if (!box) {
        // Not laid out yet — fill the container and recompute on the next
        // loadedmetadata/resize.
        setStyle({ position: "absolute", inset: 0 });
        return;
      }

      setStyle({
        position: "absolute",
        left: box.left,
        top: box.top,
        width: box.width,
        height: box.height,
      });
    };

    calc();
    video.addEventListener("loadedmetadata", calc);
    video.addEventListener("resize", calc);

    // Observe both: under `max-*` a container resize only RECENTRES the element,
    // moving offsetLeft/offsetTop without changing its own box, and
    // ResizeObserver does not fire on a position-only change.
    const ro = new ResizeObserver(calc);
    ro.observe(video);
    if (video.parentElement) ro.observe(video.parentElement);

    return () => {
      video.removeEventListener("loadedmetadata", calc);
      video.removeEventListener("resize", calc);
      ro.disconnect();
    };
  }, [videoRef]);

  return (
    <div ref={wrapperRef} style={style} className="overflow-hidden">
      {children}
    </div>
  );
}

// ─── Component ────────────────────────────────────────────────────────────────

const SPEED_OPTIONS = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;

const API_BASE = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

function resolveUrl(url: string): string {
  return url.startsWith("/") ? `${API_BASE}${url}` : url;
}

export function VideoPlayer({
  assetId,
  comments = [],
  overlay,
  className,
  initialStreamUrl,
  compareVersionId,
  currentVersionNumber,
  compareVersionNumber,
  compareComments = [],
  onAudioSourceChange,
  canSetProjection = false,
}: VideoPlayerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [streamUrl, setStreamUrl] = useState<string | null>(null);
  const [compareStreamUrl, setCompareStreamUrl] = useState<string | null>(null);
  const [loop, setLoop] = useState(false);

  const { isDrawingMode, timeFormat, setTimeFormat, setPlayheadTime, currentVersion, setCurrentVersion } =
    useReviewStore();
  const { registerPauseHandler, registerTogglePlayHandler, refetchVersions } = useReview();
  const [timeFormatOpen, setTimeFormatOpen] = useState(false);
  // The media's own width/height ratio, used to size the stage on a portrait
  // phone. 16/9 until `loadedmetadata` lands, so nothing jumps in the common
  // case. See the stage below for why this is needed at all.
  const [mediaAspect, setMediaAspect] = useState(16 / 9);

  // Below `sm` the transport row runs out of width and the controls crowd, so
  // the secondary ones move behind an overflow menu and the primary ones get a
  // 44px touch target instead of 28px.
  const compact = !useMediaQuery(MEDIA_SM);
  const [overflowOpen, setOverflowOpen] = useState(false);
  // The Quality row in the overflow menu swaps the menu's rows for the list of
  // rungs; the menu starts on its own rows each time it opens.
  const [qualityListOpen, setQualityListOpen] = useState(false);
  const overflowRef = useRef<HTMLDivElement>(null);
  const timeFormatRef = useRef<HTMLDivElement>(null);
  const [compareMode, setCompareMode] = useState<'columns' | 'rows' | 'wipe' | 'overlay'>('columns');
  const [wipePosition, setWipePosition] = useState(50);
  const [overlayOpacity, setOverlayOpacity] = useState(50);
  const [audioSource, setAudioSource] = useState<'primary' | 'compare'>('primary');
  const stageRef = useRef<HTMLDivElement>(null);
  const swallowStageClickRef = useRef(false);

  // Close the overflow menu on an outside press. `pointerdown`, not
  // `mousedown`: the scrubber calls preventDefault on its own pointer events,
  // and a touch there would otherwise never produce the compatibility mouse
  // event this needs to hear.
  useEffect(() => {
    if (!overflowOpen) return;
    const onDown = (e: PointerEvent) => {
      if (!overflowRef.current?.contains(e.target as Node)) {
        setOverflowOpen(false);
        if (stageRef.current?.contains(e.target as Node)) {
          swallowStageClickRef.current = true;
        }
      }
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [overflowOpen]);

  useEffect(() => {
    if (!overflowOpen) setQualityListOpen(false);
  }, [overflowOpen]);

  useEffect(() => {
    if (!timeFormatOpen) return;
    const handleClick = (e: MouseEvent) => {
      if (
        timeFormatRef.current &&
        !timeFormatRef.current.contains(e.target as Node)
      ) {
        setTimeFormatOpen(false);
        if (stageRef.current?.contains(e.target as Node)) {
          swallowStageClickRef.current = true;
        }
      }
    };
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [timeFormatOpen]);

  function displayTime(seconds: number): string {
    switch (timeFormat) {
      case "frames":
        return formatFrames(seconds);
      case "standard":
        return formatTime(seconds);
      case "timecode":
        return formatTimecode(seconds);
      default:
        return formatTimecode(seconds);
    }
  }

  const versionId = currentVersion?.id;
  const projectionKey = versionId ?? assetId;
  const videoFile = currentVersion?.files?.find((f) => f.file_type === "video");
  const savedProjection: Projection = videoFile?.projection ?? "flat";
  // This browser's own view choice; null follows the version's saved projection.
  const [projectionOverride, setProjectionOverride] = useState<Projection | null>(null);
  useEffect(() => setProjectionOverride(loadProjection(projectionKey)), [projectionKey]);
  const projection = projectionOverride ?? savedProjection;
  const setProjection = useCallback(
    (p: Projection) => {
      setProjectionOverride(p === savedProjection ? null : p);
      saveProjection(projectionKey, p, savedProjection);
    },
    [projectionKey, savedProjection],
  );
  const [savingProjection, setSavingProjection] = useState(false);
  const canSaveProjection =
    canSetProjection && !!videoFile && !compareVersionId && projection !== savedProjection;
  const saveProjectionForEveryone = async () => {
    if (!currentVersion || !videoFile) return;
    setSavingProjection(true);
    try {
      const updated = await api.put<MediaFile>(
        `/assets/${assetId}/versions/${currentVersion.id}/projection`,
        { projection },
      );
      setCurrentVersion({
        ...currentVersion,
        files: currentVersion.files?.map((f) => (f.id === updated.id ? updated : f)),
      });
      saveProjection(projectionKey, projection, projection);
      setProjectionOverride(null);
      void refetchVersions();
    } catch {
      /* the button stays, so the owner can retry */
    } finally {
      setSavingProjection(false);
    }
  };
  const cycleProjection = () =>
    setProjection(PROJECTION_ORDER[(PROJECTION_ORDER.indexOf(projection) + 1) % PROJECTION_ORDER.length]);
  const immersive = projection !== "flat" && !compareVersionId ? projection : null;

  // Load the stream URL — reset immediately on asset OR version change so the old
  // video doesn't keep playing while the new URL is being fetched.
  useEffect(() => {
    // Guard against a superseded fetch: rapid version switching starts overlapping
    // requests, and without this a slower earlier response could land last and leave
    // the player on the wrong version's stream.
    let ignore = false;
    setStreamUrl(null);
    if (initialStreamUrl) {
      setStreamUrl(resolveUrl(initialStreamUrl));
      return;
    }
    // Pin the stream to the selected version — without version_id the API falls
    // back to the latest version, so the switcher never actually changes the
    // playing stream (#66).
    const streamPath = versionId
      ? `/assets/${assetId}/stream?version_id=${versionId}`
      : `/assets/${assetId}/stream`;
    api
      .get<StreamUrlResponse>(streamPath)
      .then((data) => {
        if (ignore) return;
        // HLS proxy returns relative paths — prepend API URL
        const url = data.url.startsWith("/")
          ? `${process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000"}${data.url}`
          : data.url;
        setStreamUrl(url);
      })
      .catch(() => {
        /* stream URL errors handled by player error state */
      });
    return () => {
      ignore = true;
    };
  }, [assetId, initialStreamUrl, versionId]);

  // Load compare stream URL
  useEffect(() => {
    if (!compareVersionId) {
      setCompareStreamUrl(null);
      return;
    }
    api
      .get<StreamUrlResponse>(`/assets/${assetId}/stream?version_id=${compareVersionId}`)
      .then((data) => setCompareStreamUrl(resolveUrl(data.url)))
      .catch(() => {});
  }, [assetId, compareVersionId]);

  const player = useVideoPlayer(streamUrl);
  const compare = useHlsVideo(compareStreamUrl);
  const compareVideoRef = compare.videoRef;

  const {
    videoRef,
    isPlaying,
    currentTime,
    duration,
    buffered,
    volume,
    isMuted,
    playbackRate,
    qualityLevels,
    currentQuality,
    selectedQuality,
    isLoading,
    isFullscreen,
    error,
    pause: _pause,
    togglePlay: _togglePlay,
    seek: _seek,
    setPlaybackRate: _setPlaybackRate,
    setQuality,
    setVolume,
    toggleMute,
    toggleFullscreen,
  } = player;

  // ─── Synced controls — command both videos ────────────────────────────────

  const play = useCallback(() => {
    videoRef.current?.play().catch(() => {});
    compareVideoRef.current?.play().catch(() => {});
  }, [videoRef, compareVideoRef]);

  const pause = useCallback(() => {
    _pause();
    compareVideoRef.current?.pause();
  }, [_pause, compareVideoRef]);

  const seek = useCallback(
    (time: number) => {
      _seek(time);
      const b = compareVideoRef.current;
      if (b) b.currentTime = Math.max(0, Math.min(time, b.duration || 0));
    },
    [_seek, compareVideoRef],
  );

  // Primary goes through the hook's toggle (keeps its iOS first-tap retry);
  // the compare video just follows.
  const togglePlay = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    const wasPaused = video.paused;
    _togglePlay();
    const b = compareVideoRef.current;
    if (!b) return;
    if (wasPaused) b.play().catch(() => {});
    else b.pause();
  }, [videoRef, _togglePlay, compareVideoRef]);

  const setPlaybackRate = useCallback(
    (rate: number) => {
      _setPlaybackRate(rate);
      if (compareVideoRef.current)
        compareVideoRef.current.playbackRate = rate;
    },
    [_setPlaybackRate, compareVideoRef],
  );

  // ─── Stall sync — pause both when either buffers, resume when both ready ──

  useEffect(() => {
    if (!compareVersionId) return;
    const a = videoRef.current;
    const b = compareVideoRef.current;
    if (!a || !b) return;

    const s = { a: false, b: false, wasPlaying: false };

    const stallA = () => {
      if (!s.a) {
        s.wasPlaying = !a.paused;
        s.a = true;
        a.pause();
        b.pause();
      }
    };
    const stallB = () => {
      if (!s.b) {
        if (!s.a) s.wasPlaying = !b.paused;
        s.b = true;
        a.pause();
        b.pause();
      }
    };
    const tryResume = () => {
      if (!s.a && !s.b && s.wasPlaying) {
        s.wasPlaying = false;
        a.play().catch(() => {});
        b.play().catch(() => {});
      }
    };
    const unstallA = () => {
      s.a = false;
      tryResume();
    };
    const unstallB = () => {
      s.b = false;
      tryResume();
    };

    a.addEventListener("waiting", stallA);
    b.addEventListener("waiting", stallB);
    a.addEventListener("canplay", unstallA);
    b.addEventListener("canplay", unstallB);

    return () => {
      a.removeEventListener("waiting", stallA);
      b.removeEventListener("waiting", stallB);
      a.removeEventListener("canplay", unstallA);
      b.removeEventListener("canplay", unstallB);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [compareVersionId]);

  // Sync muted state to whichever video is the audio source
  useEffect(() => {
    const a = videoRef.current;
    const b = compareVideoRef.current;
    if (!compareVersionId) {
      if (b) b.muted = true;
      return;
    }
    if (a) a.muted = audioSource === 'compare';
    if (b) b.muted = audioSource !== 'compare';
  }, [audioSource, compareVersionId, videoRef, compareVideoRef]);

  // Reset audio source when compare is dismissed
  useEffect(() => {
    if (!compareVersionId) setAudioSource('primary');
  }, [compareVersionId]);

  // Notify parent whenever audio source changes
  useEffect(() => {
    onAudioSourceChange?.(audioSource);
  }, [audioSource, onAudioSourceChange]);
  const currentQualityLabel = qualityLevels.find((level) => level.index === currentQuality)?.label;
  const autoQualityLabel = currentQualityLabel ? "Auto (" + currentQualityLabel + ")" : "Auto";
  const selectedQualityLabel = selectedQuality === -1
    ? autoQualityLabel
    : qualityLevels.find((level) => level.index === selectedQuality)?.label ?? "Auto";

  // A source can be vertical or 4:3, so the stage must not assume 16:9.
  // `resize` covers a version switch that changes the dimensions without
  // remounting the element.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const read = () => {
      if (video.videoWidth && video.videoHeight) {
        setMediaAspect(video.videoWidth / video.videoHeight);
      }
    };
    read();
    video.addEventListener("loadedmetadata", read);
    video.addEventListener("resize", read);
    return () => {
      video.removeEventListener("loadedmetadata", read);
      video.removeEventListener("resize", read);
    };
  }, [videoRef, streamUrl]);

  // Register pause handler with review provider
  useEffect(() => {
    registerPauseHandler(pause);
  }, [registerPauseHandler, pause]);

  // And the toggle, for the mobile comment sheet's play/pause button, so it
  // gets the same first-tap retry and pause disarm as this player's own.
  useEffect(() => registerTogglePlayHandler(togglePlay), [registerTogglePlayHandler, togglePlay]);

  // Sync video currentTime to review store so comment input shows same timecode
  const lastSyncRef = useRef(0);
  useEffect(() => {
    const now = Date.now();
    if (now - lastSyncRef.current > 100) {
      setPlayheadTime(currentTime);
      lastSyncRef.current = now;
    }
  }, [currentTime, setPlayheadTime]);

  // Keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        isDrawingMode
      ) {
        return;
      }

      switch (e.code) {
        case "Space":
          e.preventDefault();
          togglePlay();
          break;
        case "ArrowLeft":
          e.preventDefault();
          seek(currentTime - 5);
          break;
        case "ArrowRight":
          e.preventDefault();
          seek(currentTime + 5);
          break;
        case "KeyJ":
          seek(currentTime - 10);
          break;
        case "KeyK":
          togglePlay();
          break;
        case "KeyL":
          seek(currentTime + 10);
          break;
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [togglePlay, seek, currentTime, isDrawingMode]);

  const handleContainerClick = useCallback(() => {
    if (swallowStageClickRef.current) {
      swallowStageClickRef.current = false;
      return;
    }
    if (!isDrawingMode) {
      togglePlay();
    }
  }, [togglePlay, isDrawingMode]);

  const handleFullscreen = useCallback(() => {
    if (containerRef.current) {
      toggleFullscreen(containerRef.current);
    }
  }, [toggleFullscreen]);

  const handleSpeedCycle = useCallback(() => {
    const idx = SPEED_OPTIONS.indexOf(
      playbackRate as (typeof SPEED_OPTIONS)[number],
    );
    const next = SPEED_OPTIONS[(idx + 1) % SPEED_OPTIONS.length];
    setPlaybackRate(next);
  }, [playbackRate, setPlaybackRate]);

  return (
    <div
      ref={containerRef}
      className={cn(
        // Top-aligned in portrait, deliberately. The stage is a fixed-ratio box,
        // so on a portrait phone there is almost always leftover height, and how
        // much depends entirely on the source: a 9:16 clip leaves ~65px, a
        // cinematic one leaves ~470px because it is only ~180px tall at full
        // width. Centring that much slack floats the picture in the middle of
        // the screen with a large gap above it, and pushes the drawing surface
        // away from the thumb. Keeping the media under the header puts the
        // leftover between the controls and the comment sheet, which is where
        // the sheet expands into anyway.
        "flex flex-col h-full w-full",
        isFullscreen && "fixed inset-0 z-50",
        className,
      )}
    >
      {/* Video area */}
      <div
        ref={stageRef}
        onPointerDownCapture={() => {
          swallowStageClickRef.current = false;
        }}
        // On a portrait phone the stage used to be `flex-1` with no relationship
        // to the media, so it took every pixel the column had left and
        // `object-contain` letterboxed a 16:9 video inside a box twice its
        // height: ~200px of black above and below, with the controls pushed off
        // the bottom (#331). Below `md` in portrait it is sized from the media's
        // own ratio instead. Everywhere else it fills the column exactly as
        // before, so desktop is untouched.
        className={cn(
          "relative min-h-0 bg-black overflow-hidden cursor-pointer touch-manipulation",
          // w-full is load-bearing. With only `aspect-ratio` + `max-height`, the
          // clamped height makes the width definite via the ratio, so
          // `align-items: stretch` no longer applies and the stage ends up
          // narrower than the column and flush left: a 608x1080 source measured
          // 302px wide in a 440px column on an iPhone 16 Pro Max, with all 138px
          // of letterbox on the right. Pinning the width instead lets
          // `object-contain` centre the picture and split the bands evenly.
          // (Do not reach for `mx-auto` here: auto cross-axis margins also
          // disable stretch, and the width then collapses to the content width,
          // which is 0 because the video is absolutely positioned.)
          "flex-1 max-md:portrait:flex-none max-md:portrait:w-full max-md:portrait:aspect-[var(--stage-aspect)]",
          // A vertical source (9:16) is taller than the screen at full width, so
          // the ratio alone would push the controls back off the bottom. Cap it
          // and let `object-contain` do the rest.
          // The consumer sets --ff-stage-max to the height actually left above
          // the comment sheet, so the whole frame stays visible as the sheet
          // opens. 70dvh is the fallback for surfaces with no sheet, where the
          // only job is to stop a vertical source pushing the controls off.
          "max-md:portrait:max-h-[var(--ff-stage-max,70dvh)]",
        )}
        style={{ "--stage-aspect": String(mediaAspect) } as React.CSSProperties}
        onClick={handleContainerClick}
      >
        {/* Both slots stay in the DOM when comparing — mode is driven by CSS only so videoRefs never remount */}
        <div className={cn("relative flex h-full w-full", compareMode === 'rows' && "flex-col")}>
          {/* Primary slot */}
          <div
            className={cn(
              "relative overflow-hidden touch-manipulation",
              !compareVersionId
                ? "w-full"
                : compareMode === 'columns'
                  ? "flex-1 border-r border-white/10"
                  : compareMode === 'rows'
                    ? "flex-1 border-b border-white/10"
                    : "absolute inset-0",
            )}
          >
            {compareVersionId && (
              <button
                onClick={(e) => { e.stopPropagation(); setAudioSource('primary'); }}
                className={cn(
                  "absolute z-10 flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 rounded-md transition-all",
                  compareMode === 'columns' || compareMode === 'rows' ? "top-2 left-2" : "top-2 right-2",
                  audioSource === 'primary'
                    ? "bg-accent text-white shadow-md shadow-accent/40"
                    : "bg-black/70 text-white/40 border border-white/10 hover:text-white/70 hover:border-white/25",
                )}
                title="Play audio from this version"
              >
                {currentVersionNumber != null ? `v${currentVersionNumber}` : 'A'}
                <Volume2 className="h-3 w-3" />
              </button>
            )}
            <video
              ref={videoRef}
              className={cn(
                "absolute inset-0 w-full h-full object-contain",
                isDrawingMode ? "pointer-events-none" : "",
                immersive && "opacity-0",
              )}
              playsInline
              preload="metadata"
            />
            {immersive && (
              <ImmersiveView videoRef={videoRef} projection={immersive} onTogglePlay={togglePlay} />
            )}
            {isLoading && (
              <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                <div className="w-10 h-10 border-4 border-white/20 border-t-white rounded-full animate-spin" />
              </div>
            )}
            {error && (
              <div className="absolute inset-0 flex items-center justify-center bg-black/60">
                <p className="text-red-400 text-sm">{error}</p>
              </div>
            )}
            {overlay && !immersive && (
              <VideoFrameConstraint videoRef={videoRef}>
                {overlay}
              </VideoFrameConstraint>
            )}
          </div>

          {/* Compare slot — always in DOM when compareVersionId is set */}
          {compareVersionId && (
            <div
              className={cn(
                "relative overflow-hidden touch-manipulation",
                compareMode === 'columns' || compareMode === 'rows' ? "flex-1" : "absolute inset-0",
              )}
              style={compareMode === 'wipe' ? { clipPath: `inset(0 ${100 - wipePosition}% 0 0)` } : undefined}
            >
              <button
                onClick={(e) => { e.stopPropagation(); setAudioSource('compare'); }}
                className={cn(
                  "absolute top-2 left-2 z-10 flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 rounded-md transition-all",
                  audioSource === 'compare'
                    ? "bg-accent text-white shadow-md shadow-accent/40"
                    : "bg-black/70 text-white/40 border border-white/10 hover:text-white/70 hover:border-white/25",
                )}
                title="Play audio from this version"
              >
                {compareVersionNumber != null ? `v${compareVersionNumber}` : 'B'}
                <Volume2 className="h-3 w-3" />
              </button>
              <video
                ref={compareVideoRef}
                className="absolute inset-0 w-full h-full object-contain"
                style={{ opacity: compareMode === 'overlay' ? overlayOpacity / 100 : 1 }}
                playsInline
                preload="metadata"
              />
              {compare.isLoading && (
                <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                  <div className="w-8 h-8 border-4 border-white/20 border-t-white rounded-full animate-spin" />
                </div>
              )}
              {compare.error && (
                <div className="absolute inset-0 flex items-center justify-center bg-black/60">
                  <p className="text-red-400 text-sm">{compare.error}</p>
                </div>
              )}
            </div>
          )}

          {/* Wipe divider line */}
          {compareVersionId && compareMode === 'wipe' && (
            <div
              className="absolute top-0 bottom-0 w-px bg-white/60 z-20 pointer-events-none"
              style={{ left: `${wipePosition}%` }}
            />
          )}
        </div>
      </div>

      {/* Progress bar */}
      <div className="shrink-0 bg-bg-primary">
        <ProgressBar
          currentTime={currentTime}
          duration={duration}
          buffered={buffered}
          comments={audioSource === 'compare' ? compareComments : comments}
          streamUrl={streamUrl}
          onSeek={seek}
        />
      </div>

      {/* Bottom transport bar (matches audio player style) */}
      <div
        className={cn(
          "flex items-center justify-between bg-bg-secondary/80 border-t border-border shrink-0",
          // min-h, not h: the row carries its own safe-area padding below, and a
          // fixed height would let that padding eat into the 44px buttons rather
          // than growing the row.
          compact ? "min-h-12 gap-1 px-3" : "h-12 px-4",
        )}
        style={compact ? { paddingBottom: "env(safe-area-inset-bottom)" } : undefined}
      >
        {/* Left: Play, Loop, Speed, Volume */}
        <div className="flex items-center gap-2">
          <button
            onClick={togglePlay}
            className={cn("flex items-center justify-center rounded text-text-primary hover:bg-bg-hover transition-colors", compact ? "h-11 w-11" : "h-7 w-7")}
            aria-label={isPlaying ? "Pause" : "Play"}
          >
            {isPlaying ? (
              <Pause className="h-4 w-4" />
            ) : (
              <Play className="h-4 w-4" />
            )}
          </button>

            {!compact && (
              <>
            <button
              onClick={() => setLoop((p) => !p)}
              className={cn(
                "flex h-7 w-7 items-center justify-center rounded transition-colors",
                loop
                  ? "text-accent bg-accent/10"
                  : "text-text-tertiary hover:text-text-secondary hover:bg-bg-hover",
              )}
              aria-label="Loop"
            >
              <Repeat className="h-4 w-4" />
            </button>
  
            <button
              onClick={handleSpeedCycle}
              className="flex h-7 items-center justify-center rounded px-1.5 text-xs font-medium text-text-secondary hover:bg-bg-hover hover:text-text-primary transition-colors tabular-nums"
              aria-label="Playback speed"
            >
              {playbackRate}x
            </button>
  
            <button
              onClick={toggleMute}
              className="flex h-7 w-7 items-center justify-center rounded text-text-tertiary hover:text-text-secondary hover:bg-bg-hover transition-colors"
              aria-label={isMuted ? "Unmute" : "Mute"}
            >
              {isMuted || volume === 0 ? (
                <VolumeX className="h-4 w-4" />
              ) : (
                <Volume2 className="h-4 w-4" />
              )}
            </button>
              </>
            )}
        </div>

        {/* Center: Timecode display with format picker */}
        <div className="relative" ref={timeFormatRef}>
          <button
            onClick={() => setTimeFormatOpen((p) => !p)}
            className="flex items-center gap-1.5 rounded-md bg-bg-tertiary px-3 py-1 hover:bg-bg-hover transition-colors"
          >
            <span className="font-mono text-sm text-text-primary tabular-nums tracking-wide">
              {timeFormat === "timecode" ? (
                displayTime(currentTime)
              ) : (
                <>
                  {displayTime(currentTime)}{" "}
                  <span className="text-text-tertiary">/</span>{" "}
                  {displayTime(duration)}
                </>
              )}
            </span>
            <ChevronUp
              className={cn(
                "h-3 w-3 text-text-tertiary transition-transform",
                timeFormatOpen && "rotate-180",
              )}
            />
          </button>
          {timeFormatOpen && (
            <div className="absolute bottom-full left-1/2 -translate-x-1/2 slide-in-from-left-1/2 mb-2 z-50 w-48 rounded-xl border border-white/10 bg-[#2a2a30] shadow-2xl py-1.5 animate-in fade-in zoom-in-95 duration-100">
              <div className="px-3 py-2 text-[11px] text-text-tertiary uppercase tracking-wider font-medium">
                Time Format
              </div>
              {(
                [
                  { id: "frames" as TimeFormat, label: "Frames" },
                  { id: "standard" as TimeFormat, label: "Standard" },
                  { id: "timecode" as TimeFormat, label: "Timecode" },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  className={cn(
                    "flex w-full items-center justify-between px-3 py-2 text-[13px] transition-colors",
                    timeFormat === item.id
                      ? "text-text-primary"
                      : "text-text-secondary hover:bg-white/5",
                  )}
                  onClick={() => {
                    setTimeFormat(item.id);
                    setTimeFormatOpen(false);
                  }}
                >
                  {item.label}
                  {timeFormat === item.id && (
                    <Check className="h-4 w-4 text-accent" />
                  )}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Right: Compare mode, Quality, Fullscreen */}
        <div className="flex items-center gap-2">
          {compareVersionId && (
            <div className="flex items-center rounded border border-border overflow-hidden">
              <button
                onClick={() => setCompareMode('columns')}
                className={cn(
                  "flex h-7 w-7 items-center justify-center transition-colors",
                  compareMode === 'columns'
                    ? "bg-accent/15 text-accent"
                    : "text-text-tertiary hover:text-text-secondary hover:bg-bg-hover",
                )}
                title="Side by side"
              >
                <Columns2 className="h-3.5 w-3.5" />
              </button>
              <button
                onClick={() => setCompareMode('rows')}
                className={cn(
                  "flex h-7 w-7 items-center justify-center transition-colors border-l border-border",
                  compareMode === 'rows'
                    ? "bg-accent/15 text-accent"
                    : "text-text-tertiary hover:text-text-secondary hover:bg-bg-hover",
                )}
                title="Stacked"
              >
                <Rows2 className="h-3.5 w-3.5" />
              </button>
              <button
                onClick={() => setCompareMode('wipe')}
                className={cn(
                  "flex h-7 w-7 items-center justify-center transition-colors border-l border-border",
                  compareMode === 'wipe'
                    ? "bg-accent/15 text-accent"
                    : "text-text-tertiary hover:text-text-secondary hover:bg-bg-hover",
                )}
                title="Wipe"
              >
                <FlipHorizontal2 className="h-3.5 w-3.5" />
              </button>
              <button
                onClick={() => setCompareMode('overlay')}
                className={cn(
                  "flex h-7 w-7 items-center justify-center transition-colors border-l border-border",
                  compareMode === 'overlay'
                    ? "bg-accent/15 text-accent"
                    : "text-text-tertiary hover:text-text-secondary hover:bg-bg-hover",
                )}
                title="Overlay"
              >
                <Layers className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
          {compareVersionId && compareMode === 'wipe' && (
            <div className="flex items-center gap-1.5">
              <input
                type="range"
                min={0}
                max={100}
                value={wipePosition}
                onChange={(e) => setWipePosition(Number(e.target.value))}
                className="w-20 accent-accent cursor-pointer"
                title="Wipe position"
              />
              <span className="text-xs text-text-tertiary tabular-nums w-7 text-right">
                {wipePosition}%
              </span>
            </div>
          )}
          {compareVersionId && compareMode === 'overlay' && (
            <div className="flex items-center gap-1.5">
              <input
                type="range"
                min={0}
                max={100}
                value={overlayOpacity}
                onChange={(e) => setOverlayOpacity(Number(e.target.value))}
                className="w-20 accent-accent cursor-pointer"
                title="Overlay opacity"
              />
              <span className="text-xs text-text-tertiary tabular-nums w-7 text-right">
                {overlayOpacity}%
              </span>
            </div>
          )}
          {compact && (
            <div className="relative" ref={overflowRef}>
              <button
                onClick={() => setOverflowOpen((p) => !p)}
                className="flex h-11 w-11 items-center justify-center rounded text-text-tertiary hover:text-text-primary hover:bg-bg-hover transition-colors"
                aria-label="More controls"
                aria-expanded={overflowOpen}
              >
                <MoreHorizontal className="h-5 w-5" />
              </button>
              {overflowOpen && (
                <div className="absolute bottom-full right-0 mb-2 z-50 w-44 rounded-xl border border-border bg-bg-elevated shadow-2xl py-1.5">
                  {/* Quality lives here below sm rather than as an inline
                      <select>: the select is ~69px wide, which the compact row
                      has no room for at 360px, and its text-xs would trip
                      iOS Safari's zoom-on-focus. Opening it replaces the rows
                      rather than appending to them: the menu opens upward from
                      a transport row that sits only ~190-245px below the top
                      of the player on a portrait phone, and four rows (190px)
                      is what fits there. Auto plus the ladder's at most three
                      rungs is exactly four. */}
                  {qualityListOpen ? (
                    [{ index: -1, label: autoQualityLabel }, ...qualityLevels].map((level) => (
                      <button
                        key={level.index}
                        onClick={() => { setQuality(level.index); setOverflowOpen(false); }}
                        className="flex h-11 w-full items-center justify-between px-3 text-[13px] text-text-secondary hover:bg-bg-hover transition-colors"
                        aria-label={`Quality ${level.label}`}
                      >
                        {level.label}
                        {selectedQuality === level.index && <Check className="h-4 w-4 text-accent" />}
                      </button>
                    ))
                  ) : (
                    <>
                      <button
                        onClick={() => { setLoop((v) => !v); setOverflowOpen(false); }}
                        className="flex h-11 w-full items-center justify-between px-3 text-[13px] text-text-secondary hover:bg-bg-hover transition-colors"
                      >
                        Loop
                        {loop && <Check className="h-4 w-4 text-accent" />}
                      </button>
                      <button
                        onClick={() => { handleSpeedCycle(); }}
                        className="flex h-11 w-full items-center justify-between px-3 text-[13px] text-text-secondary hover:bg-bg-hover transition-colors"
                      >
                        Speed
                        <span className="tabular-nums text-text-tertiary">{playbackRate}x</span>
                      </button>
                      <button
                        onClick={() => { toggleMute(); setOverflowOpen(false); }}
                        className="flex h-11 w-full items-center justify-between px-3 text-[13px] text-text-secondary hover:bg-bg-hover transition-colors"
                      >
                        {isMuted || volume === 0 ? 'Unmute' : 'Mute'}
                        {isMuted || volume === 0 ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
                      </button>
                      {!compareVersionId && (
                        <button
                          onClick={cycleProjection}
                          className="flex h-11 w-full items-center justify-between px-3 text-[13px] text-text-secondary hover:bg-bg-hover transition-colors"
                        >
                          View
                          <span className="truncate pl-2 text-text-tertiary">{projectionLabel(projection)}</span>
                        </button>
                      )}
                      {canSaveProjection && (
                        <button
                          onClick={() => { void saveProjectionForEveryone(); setOverflowOpen(false); }}
                          disabled={savingProjection}
                          className="flex h-11 w-full items-center px-3 text-[13px] text-accent hover:bg-bg-hover transition-colors"
                        >
                          Save view as default
                        </button>
                      )}
                      {qualityLevels.length > 0 && (
                        <button
                          onClick={() => setQualityListOpen(true)}
                          className="flex h-11 w-full items-center justify-between px-3 text-[13px] text-text-secondary hover:bg-bg-hover transition-colors"
                        >
                          Quality
                          <span className="flex items-center gap-1 text-text-tertiary">
                            {selectedQualityLabel}
                            <ChevronRight className="h-3 w-3" />
                          </span>
                        </button>
                      )}
                    </>
                  )}
                </div>
              )}
            </div>
          )}
          {!compact && !compareVersionId && (
            <select
              value={projection}
              onChange={(e) => setProjection(e.target.value as Projection)}
              className="bg-transparent text-text-secondary text-xs border border-border rounded px-1.5 py-1 cursor-pointer shrink-0 hover:text-text-primary transition-colors"
              aria-label="Projection"
              title="Projection"
            >
              {PROJECTION_ORDER.map((p) => (
                <option key={p} value={p} className="bg-bg-secondary">
                  {projectionLabel(p)}
                </option>
              ))}
            </select>
          )}
          {!compact && canSaveProjection && (
            <button
              onClick={saveProjectionForEveryone}
              disabled={savingProjection}
              className="shrink-0 rounded border border-accent/50 px-1.5 py-1 text-xs text-accent hover:bg-accent/10 transition-colors disabled:opacity-50"
              title="Make this the default view of this version for everyone"
            >
              Save as default
            </button>
          )}
          {/* Quality selector (in the overflow menu when compact) */}
          {!compact && qualityLevels.length > 0 && (
            <select
              value={selectedQuality}
              onChange={(e) => setQuality(parseInt(e.target.value, 10))}
              className="bg-transparent text-text-secondary text-xs border border-border rounded px-1.5 py-1 cursor-pointer shrink-0 hover:text-text-primary transition-colors"
              aria-label="Quality"
            >
              <option value={-1} className="bg-bg-secondary">
                {autoQualityLabel}
              </option>
              {qualityLevels.map((level) => (
                <option
                  key={level.index}
                  value={level.index}
                  className="bg-bg-secondary"
                >
                  {level.label}
                </option>
              ))}
            </select>
          )}

          <button
            onClick={handleFullscreen}
            className={cn("flex items-center justify-center rounded text-text-tertiary hover:text-text-primary hover:bg-bg-hover transition-colors", compact ? "h-11 w-11" : "h-7 w-7")}
            aria-label={isFullscreen ? "Exit fullscreen" : "Enter fullscreen"}
          >
            {isFullscreen ? (
              <Minimize className="h-4 w-4" />
            ) : (
              <Maximize className="h-4 w-4" />
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
