import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Part, Score } from "@flipbook-md/score/browser";
import type { SongEdits } from "./document";
import { Effects } from "./Effects";
import { NumberField } from "./fields";
import { LOUDEST, placesOf, toDb, tooLoudBy } from "./mix";
import type { Player } from "./player";

const volumeName = (gain: number) => (gain ? `${toDb(gain).toFixed(1)} dB` : "Silent");
const panName = (pan: number) =>
  pan ? `${Math.round(Math.abs(pan) * 100)}% ${pan < 0 ? "left" : "right"}` : "Middle";
const VOLUME = { min: 0, max: 4, step: 0.001, square: true, says: volumeName };
const PAN = { min: -1, max: 1, step: 0.05, says: panName };

const listed = (parts: readonly Part[]) => parts.map((part) => part.id).join(", ");

/** US-67: how loud each part is, where it sits, and which parts are heard. */
export function Mixer({
  doc,
  score,
  solo,
  onSolo,
  player,
  readOnly,
}: {
  doc: SongEdits;
  score: Score;
  solo: readonly string[];
  onSolo: (solo: readonly string[]) => void;
  player: Player;
  readOnly: boolean;
}) {
  const [refused, setRefused] = useState<string | null>(null);
  const { parts } = score;
  const muted = parts.filter((part) => part.mute);
  const alone = parts.filter((part) => solo.includes(part.id));
  const heard = placesOf(parts, solo);
  const silent =
    muted.length === parts.length
      ? "Every part is muted, so the song is silent."
      : heard.some((part) => part.gain)
        ? null
        : alone.length
          ? "Nothing is heard, because every part with solo is muted or has no volume."
          : "Nothing is heard, because no part has any volume.";

  return (
    <section aria-labelledby="mixer-title" className="mixer" data-testid="mixer">
      <h2 id="mixer-title">Mixer</h2>
      <Meter player={player} />
      <ul className="strips">
        {parts.map(({ id, gain, pan, mute = false, effects = [] }, i) => (
          <li key={id} role="group" aria-label={id} data-silent={heard[i]!.gain ? undefined : ""}>
            <strong title={id}>{id}</strong>
            <div className="strip-switches">
              <button
                type="button"
                aria-pressed={mute}
                disabled={readOnly}
                onClick={() =>
                  // Without the field, a part is heard, so the file goes back to how it was.
                  setRefused(mute ? doc.remove(["parts", i, "mute"]) : doc.set(["parts", i, "mute"], true))
                }
              >
                Mute
              </button>
              <button
                type="button"
                aria-pressed={solo.includes(id)}
                onClick={() =>
                  onSolo(solo.includes(id) ? solo.filter((other) => other !== id) : [...solo, id])
                }
              >
                Solo
              </button>
            </div>
            <fieldset disabled={readOnly}>
              <NumberField
                label="Volume"
                value={gain}
                slider={VOLUME}
                onChange={(value, drag) => doc.set(["parts", i, "gain"], value, drag)}
              />
              <NumberField
                label="Pan"
                value={pan}
                slider={PAN}
                onChange={(value, drag) => doc.set(["parts", i, "pan"], value, drag)}
              />
            </fieldset>
            <Effects doc={doc} index={i} effects={effects} readOnly={readOnly} />
          </li>
        ))}
      </ul>
      <small className="hint">
        Volume goes from 0 to 4, and 1 is normal. Pan goes from -1 (left) to 1 (right).
      </small>
      {refused ? (
        <p className="field-error" role="alert">
          {refused}
        </p>
      ) : null}
      <div role="status" data-testid="mixer-notes">
        {silent ? <p className="mixer-warning">{silent}</p> : null}
        {muted.length ? <p>Muted, so missing from an export: {listed(muted)}.</p> : null}
        {alone.length ? (
          <p>
            You hear only {listed(alone)}. Solo is just for listening: it is not saved, and an export has all
            parts that are not muted.{" "}
            <button type="button" onClick={() => onSolo([])}>
              Turn solo off
            </button>
          </p>
        ) : null}
      </div>
    </section>
  );
}

/** The meter shows these levels, in decibels. */
const [LOW, HIGH] = [-48, 12];
const placeOn = (level: number) => Math.min(1, Math.max(0, (toDb(level || 1e-9) - LOW) / (HIGH - LOW)));
/** How much the bar falls between two pictures, so that short sounds can be seen. */
const FALL = 0.012;

/** The level before a song that is too loud is turned down, so that the cause can be found. */
function Meter({ player }: { player: Player }) {
  const { peak, exact } = useSyncExternalStore(player.subscribe, () => player.level);
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let frame = 0;
    let shown = 0;
    const show = () => {
      cancelAnimationFrame(frame);
      shown = Math.max(placeOn(player.loudnessNow), shown - FALL);
      // Leaving the page stops the sound when the bar is already gone.
      if (!bar.current) return;
      bar.current.style.setProperty("--level", String(shown));
      if (player.state === "playing" || shown) frame = requestAnimationFrame(show);
    };
    const stop = player.subscribe(show);
    show();
    return () => {
      cancelAnimationFrame(frame);
      stop();
    };
  }, [player]);

  const over = tooLoudBy(peak);
  const text = !exact
    ? "Measuring the level…"
    : over
      ? `${over.toFixed(1)} dB too loud. The whole song is turned down by that much, so it does not distort. Lower some parts to keep the others as they are.`
      : peak
        ? `The loudest moment is at ${toDb(peak).toFixed(1)} dB. Up to ${toDb(LOUDEST).toFixed(1)} dB fits.`
        : "The song is silent.";
  return (
    <div className="meter" data-loud={over ? "" : undefined}>
      <div className="meter-bar" ref={bar} aria-hidden="true" data-testid="meter-bar">
        <div className="meter-level" />
        <div className="meter-limit" style={{ left: `${placeOn(LOUDEST) * 100}%` }} />
        {peak ? <div className="meter-peak" style={{ left: `${placeOn(peak) * 100}%` }} /> : null}
      </div>
      <p data-testid="song-level">{text}</p>
    </div>
  );
}
