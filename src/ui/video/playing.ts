import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import type { Score } from "@flipbook-md/score/browser";
import type { Scene, TimingMap } from "@flipbook-md/motion/browser";
import type { SongIssue, VideoFile } from "../../shared/api";
import { trackFile } from "../../shared/video";
import { videoFileUrl } from "../api";
import { type SongSoundControls, useSongPlayer } from "../song/Transport";
import { RATE } from "../song/sound";
import { sectionOf, silence, timingOf, type Track, trackOf } from "./timing";

/** Reads the exported track of a project that has no song. */
async function loadTrack(
  id: string,
  { src, version }: VideoFile,
): Promise<{ timing: TimingMap; track: Track }> {
  const get = async (file: string) => {
    const response = await fetch(videoFileUrl(id, file, version));
    if (!response.ok) throw new Error(`${file} could not be loaded.`);
    return response;
  };
  const timing = (await (await get(src)).json()) as TimingMap;
  const bytes = await (await get(trackFile(src, timing.audio.file))).arrayBuffer();
  const audio = await new OfflineAudioContext(2, 1, RATE).decodeAudioData(bytes);
  const channels = Array.from({ length: audio.numberOfChannels }, (_, i) => audio.getChannelData(i));
  return { timing, track: trackOf(timing, channels) };
}

export interface VideoSound extends SongSoundControls {
  /** What the scene follows now, or null without music. */
  timing: TimingMap | null;
  /** What the marker counts. */
  unit: "bar" | "second";
  beatsPerBar: number;
}

/** Plays a scene with its open song, with its exported track, or in silence: always by one clock. */
export function useVideoSound({
  id,
  song,
  score,
  files,
  scene,
  whole,
}: {
  id: string;
  /** Null when the project names no song. */
  song: string | null;
  /** Null also when the song has a mistake. */
  score: Score | null;
  files: readonly VideoFile[];
  scene: Scene | null;
  /** Whether the whole song is played, also when the scene is shorter. */
  whole: boolean;
}): VideoSound {
  const sound = useSongPlayer(id, score ? song : null, score?.parts ?? null);
  const { player, setSource } = sound;

  const file = song === null ? files.find(({ type, problem }) => type === "timing" && !problem) : undefined;
  const exported = useQuery({
    queryKey: ["video-track", id, file?.src, file?.version],
    queryFn: () => loadTrack(id, file!),
    enabled: file !== undefined,
    staleTime: Infinity,
    // The samples of a long track are large.
    gcTime: 0,
    retry: false,
  });
  const loaded = file ? exported.data : undefined;
  const seconds = scene?.duration ?? null;
  const other = useMemo(() => {
    if (score) return null;
    return loaded?.track ?? silence(seconds ?? 1);
  }, [score, loaded, seconds]);
  useEffect(() => {
    if (!other) return;
    setSource((sections) => {
      for (const { index, pieces } of sections)
        player.add(sectionOf(other, index, pieces), other.sound.version, other.level);
    });
    player.load(other.sound, other.level);
    return () => setSource(null);
  }, [player, setSource, other]);

  const songSeconds = score?.duration ?? 0;
  const length = seconds === null ? null : whole ? Math.max(seconds, songSeconds) : seconds;
  useEffect(() => player.setLength(length), [player, length]);

  // The version that is heard, so that the picture and the sound change together.
  const heard = useSyncExternalStore(player.subscribe, () => player.sound);
  const energy = useSyncExternalStore(player.subscribe, () => player.energy);
  const beatsPerBar = score?.beatsPerBar ?? loaded?.timing.beats.find(({ bar }) => bar === 1)?.index ?? 4;
  const timing = useMemo(() => {
    if (!score) return loaded?.timing ?? null;
    return heard && timingOf(heard, energy, beatsPerBar);
  }, [score, loaded, heard, energy, beatsPerBar]);

  const trackProblem: SongIssue | null =
    file && exported.error
      ? {
          code: "TRACK_UNREADABLE",
          message: "The exported track could not be loaded, so the scene plays without it.",
          hint: "Export the track again, then open this video again.",
        }
      : null;
  return {
    ...sound,
    problem: sound.problem ?? trackProblem,
    timing,
    unit: score || loaded ? "bar" : "second",
    beatsPerBar: score || loaded ? beatsPerBar : 1,
  };
}
