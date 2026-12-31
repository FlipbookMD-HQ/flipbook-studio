import type { PartAudio, Score } from "@flipbook-md/score/browser";
import { NumberField } from "./fields";
import { placeOf } from "./Pattern";
import { lengthOf, type Recordings, toItsEnd } from "./recording";

const seconds = (value: number) => `${Math.round(value * 100) / 100} seconds`;

/** US-66: where a recording starts, and the piece of the file that plays. */
export function RecordingFields({
  id,
  audio,
  score,
  recordings,
  onChange,
}: {
  id: string;
  audio: PartAudio;
  score: Score;
  recordings: Recordings;
  onChange: (next: PartAudio) => string | null;
}) {
  const info = recordings.get(audio.src);
  const length = lengthOf(audio, recordings);
  const end = audio.to ?? length;
  const most = length ?? 300;
  return (
    <>
      <div className="field">
        <span>Recording</span>
        <p data-testid="recording-source">
          {audio.src}
          {length === null ? "" : `, ${seconds(length)}`}
        </p>
        {info?.problem ? (
          <p className="field-error" role="alert">
            {info.problem.message} {info.problem.hint}
          </p>
        ) : (
          <small className="hint">It plays as fast as it was recorded, also when the tempo changes.</small>
        )}
      </div>
      <NumberField
        key={`first ${id}`}
        label="First beat"
        hint={placeOf(audio.at, score.beatsPerBar)}
        value={audio.at + 1}
        limit={{ min: 1, max: 1501, why: "Use a beat from 1 to 1501." }}
        onChange={(beat) => onChange({ ...audio, at: beat - 1 })}
      />
      <NumberField
        key={`start ${id}`}
        label="Start in the file"
        unit="seconds"
        value={audio.from}
        limit={{
          min: 0,
          max: Math.max(0, (end ?? most) - 0.01),
          why: `Use a time from 0 to ${Math.round((end ?? most) * 100) / 100} seconds.`,
        }}
        onChange={(from) => onChange({ ...audio, from })}
      />
      {end === null ? null : (
        <NumberField
          key={`end ${id}`}
          label="End in the file"
          unit="seconds"
          hint={audio.to === undefined ? "Plays to the end of the file." : undefined}
          value={Math.round(end * 1000) / 1000}
          limit={{
            min: audio.from + 0.01,
            max: most,
            why: `Use a time from ${audio.from} to ${Math.round(most * 1000) / 1000} seconds.`,
          }}
          onChange={(to) => {
            return onChange(length !== null && to >= length - 0.001 ? toItsEnd(audio) : { ...audio, to });
          }}
        />
      )}
    </>
  );
}
