export function SpeakerNotesDrawer({
  open,
  notes,
  readOnly,
  onToggle,
  onChange,
}: {
  open: boolean;
  notes: string;
  readOnly?: boolean;
  onToggle: () => void;
  onChange: (notes: string) => void;
}) {
  if (!open) return null;
  return (
    <section className="speaker-notes-drawer" aria-label="Notes drawer" data-testid="speaker-notes-drawer">
      <div className="speaker-notes-head">
        <span className="mono">SPEAKER NOTES</span>
        <span className="muted mono">{notes.length} chars</span>
        <span className="spacer" />
        <button type="button" className="ghost small" onClick={onToggle} aria-label="Hide notes">
          Hide
        </button>
      </div>
      <textarea
        aria-label="Speaker notes"
        rows={3}
        value={notes}
        readOnly={readOnly}
        placeholder={readOnly ? "No speaker notes on this slide." : "Add presenter notes for this slide…"}
        onChange={(event) => {
          if (!readOnly) onChange(event.target.value);
        }}
      />
    </section>
  );
}
