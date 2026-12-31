import { useRef, useState } from "react";
import type { SongEdits } from "./document";
import { AUDIO_KINDS, importAudio } from "./import-audio";
import { addRecordingPart, recordingId, startGain } from "./recording";

/** US-66: puts a sound file into the project, and into a new part of the song. */
export function AddRecording({
  id,
  doc,
  beatNow,
  onAdded,
  onProblem,
}: {
  /** The song's. */
  id: string;
  doc: SongEdits;
  /** Where the marker is. */
  beatNow: () => number;
  onAdded: (part: string) => void;
  onProblem: (problem: string | null) => void;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const [adding, setAdding] = useState<string | null>(null);
  async function use(file: File) {
    const at = beatNow();
    onProblem(null);
    setAdding(file.name);
    const found = await importAudio(id, file);
    setAdding(null);
    if ("problem" in found) return onProblem(found.problem);
    let part = "";
    const problem = doc.edit((text, score) => {
      part = recordingId(score, file.name);
      return addRecordingPart(text, score, { id: part, src: found.src, at, gain: startGain(found.peak) });
    });
    onProblem(problem);
    if (!problem) onAdded(part);
  }
  return (
    <>
      <button type="button" disabled={adding !== null} onClick={() => picker.current?.click()}>
        Add a recording
      </button>
      <input
        ref={picker}
        type="file"
        hidden
        accept={AUDIO_KINDS}
        aria-label="Recording file"
        data-testid="recording-file"
        onChange={(event) => {
          const [file] = event.target.files ?? [];
          event.target.value = "";
          if (file) void use(file);
        }}
      />
      {adding ? (
        <span className="muted" role="status">
          Adding {adding}…
        </span>
      ) : null}
    </>
  );
}
