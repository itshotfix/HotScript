"use client";

import { useCallback, useEffect, useRef } from "react";
import { useEditorStore } from "@/lib/store";
import { cutRangeAt, PLAYHEAD_EPSILON_S } from "@/lib/edits";
import { useCutRanges } from "@/hooks/useCutRanges";
import { speedAt } from "@/lib/speed";
import { regenerationAt } from "@/lib/regenerate";

/**
 * Owns the <video>/<audio> element and the cut-skipping playback loop.
 * In video mode this is the visual preview; in audio mode it mounts a hidden
 * <audio> so playback still works when the preview panel is omitted.
 */
export default function MediaPreview() {
  const mediaUrl = useEditorStore((s) => s.mediaUrl);
  const mediaKind = useEditorStore((s) => s.mediaKind);
  const setVideoEl = useEditorStore((s) => s.setVideoEl);
  const setDuration = useEditorStore((s) => s.setDuration);
  const setPlaying = useEditorStore((s) => s.setPlaying);
  const setCurrentTime = useEditorStore((s) => s.setCurrentTime);
  const cuts = useCutRanges();

  const mediaRef = useRef<HTMLMediaElement | null>(null);
  const isAudio = mediaKind === "audio";
  const cutsRef = useRef(cuts);
  useEffect(() => {
    cutsRef.current = cuts;
  }, [cuts]);
  const speed = useEditorStore((s) => s.speed);
  const speedRef = useRef(speed);
  useEffect(() => {
    speedRef.current = speed;
  }, [speed]);

  // Regenerate Speech: one <audio> per regenerated line. Over a line's slot the
  // media element is muted and the line's audio plays in its place, kept in
  // step with the media clock (cuts, seeks and clip speed included).
  const regenerations = useEditorStore((s) => s.regenerations);
  const regensRef = useRef(regenerations);
  const playersRef = useRef(new Map<string, HTMLAudioElement>());
  const mutedByVoiceRef = useRef(false);
  useEffect(() => {
    regensRef.current = regenerations;
    const players = playersRef.current;
    const live = new Set(regenerations.map((r) => r.id));
    for (const [id, el] of players) {
      if (live.has(id)) continue;
      el.pause();
      URL.revokeObjectURL(el.src);
      players.delete(id);
    }
    for (const r of regenerations) {
      if (players.has(r.id)) continue;
      const el = new Audio(URL.createObjectURL(r.audio));
      el.preload = "auto";
      players.set(r.id, el);
    }
  }, [regenerations]);
  useEffect(() => {
    const players = playersRef.current;
    return () => {
      for (const el of players.values()) {
        el.pause();
        URL.revokeObjectURL(el.src);
      }
      players.clear();
    };
  }, []);

  const refCb = useCallback(
    (el: HTMLMediaElement | null) => {
      mediaRef.current = el;
      setVideoEl(el);
    },
    [setVideoEl]
  );

  // Play the regenerated line under the playhead (if any) instead of the media's own audio.
  const syncVoice = useCallback((media: HTMLMediaElement, t: number, rate: number) => {
    const players = playersRef.current;
    const regen = media.paused ? null : regenerationAt(t, regensRef.current);
    for (const [id, el] of players) {
      if (id !== regen?.id && !el.paused) el.pause();
    }
    if (!regen) {
      if (mutedByVoiceRef.current) {
        media.muted = false;
        mutedByVoiceRef.current = false;
      }
      return;
    }
    const el = players.get(regen.id);
    if (!el) return;
    if (!media.muted) {
      media.muted = true;
      mutedByVoiceRef.current = true;
    }
    const target = (t - regen.start) * regen.stretch;
    const voiceRate = rate * regen.stretch;
    if (Math.abs(el.playbackRate - voiceRate) > 1e-3) el.playbackRate = voiceRate;
    // A fitted line is sped up with its pitch kept, whatever the clip setting.
    el.preservesPitch = regen.stretch > 1 + 1e-3 || speedRef.current.maintainPitch;
    if (el.paused || Math.abs(el.currentTime - target) > 0.12) {
      el.currentTime = target;
      if (el.paused) void el.play().catch(() => {});
    }
  }, []);

  // Playback loop: mirror time into the store and skip over cut ranges.
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const media = mediaRef.current;
      if (media) {
        let t = media.currentTime;
        if (!media.paused) {
          const cut = cutRangeAt(t, cutsRef.current);
          if (cut) {
            const target = cut.end + PLAYHEAD_EPSILON_S;
            if (target >= media.duration - 0.05) {
              media.pause();
              media.currentTime = cut.start;
              t = cut.start;
            } else {
              media.currentTime = target;
              t = target;
            }
          }
        }
        // Each clip plays at its own speed. preservesPitch is the browser's
        // own pitch-keeping time-stretch (on by default in Chromium).
        const rate = speedAt(t, speedRef.current);
        if (Math.abs(media.playbackRate - rate) > 1e-3) media.playbackRate = rate;
        if (media.preservesPitch !== speedRef.current.maintainPitch) {
          media.preservesPitch = speedRef.current.maintainPitch;
        }
        syncVoice(media, t, rate);
        const prev = useEditorStore.getState().currentTime;
        if (Math.abs(prev - t) > 0.005) setCurrentTime(t);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [setCurrentTime, syncVoice]);

  const togglePlay = useCallback(() => {
    useEditorStore.getState().togglePlayback();
  }, []);

  if (!mediaUrl) return null;

  if (isAudio) {
    return (
      <audio
        ref={refCb}
        src={mediaUrl}
        preload="metadata"
        onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        className="hidden"
      />
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col rounded-2xl border border-neutral-200/80 bg-white p-3 shadow-sm shadow-neutral-950/[0.03] dark:border-neutral-800 dark:bg-neutral-900 dark:shadow-none">
      <div className="flex min-h-0 flex-1 items-center justify-center">
        <video
          ref={refCb}
          src={mediaUrl}
          playsInline
          onClick={togglePlay}
          onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          className="max-h-full max-w-full cursor-pointer rounded-xl bg-black shadow-lg shadow-neutral-900/10 dark:shadow-black/40"
        />
      </div>
    </div>
  );
}
