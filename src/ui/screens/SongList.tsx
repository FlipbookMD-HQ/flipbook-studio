import { useEffect, useRef, useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router-dom";
import { ApiRequestError, createSong } from "../api";
import type { SongSummary } from "../../shared/api";
import { slugify } from "./NewDeckDialog";

/** "0:08", or "1:00". */
export function clock(seconds: number): string {
  const whole = Math.round(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

/** The songs on the home page. `onCreate` is null for a viewer. */
export function SongList({ songs, onCreate }: { songs: SongSummary[]; onCreate: (() => void) | null }) {
  return (
    <section className="song-section" aria-labelledby="songs-title">
      <div className="canva-toolbar">
        <h2 className="section-heading" id="songs-title">
          Your songs
        </h2>
        {onCreate ? (
          <button type="button" onClick={onCreate}>
            + New song
          </button>
        ) : null}
      </div>
      {songs.length === 0 ? (
        <p className="muted" data-testid="no-songs">
          No songs in this folder yet. A song is made from mathematical rules, and can lead a Flipbook Motion
          video.
        </p>
      ) : (
        <ul className="deck-grid">
          {songs.map((song) => (
            <li
              key={song.id}
              className={song.error ? "deck-card broken" : "deck-card"}
              data-testid="song-card"
            >
              <Link to={`/songs/${song.id}`} className="deck-card-link">
                <div className="deck-body">
                  <h2>{song.title}</h2>
                  <p className="meta">
                    {song.error
                      ? "This song has a mistake. Open it to see how to fix it."
                      : `${clock(song.duration)} · ${song.parts} ${song.parts === 1 ? "part" : "parts"}`}
                  </p>
                  <div className="tags">
                    <span className="tag">{song.path}</span>
                    {song.error ? <span className="tag danger">Mistake</span> : null}
                  </div>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function NewSongDialog({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [title, setTitle] = useState("");
  const [name, setName] = useState<string | null>(null);
  const folder = name ?? slugify(title);

  useEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
  }, []);

  const create = useMutation({
    mutationFn: createSong,
    onSuccess: async (detail) => {
      queryClient.setQueryData(["song", detail.song.id], detail);
      await queryClient.invalidateQueries({ queryKey: ["workspace"] });
      navigate(`/songs/${detail.song.id}`);
    },
  });
  const { error } = create;
  const details = error instanceof ApiRequestError ? error.error.details : undefined;
  const fields = (details?.fields ?? []) as { path: string; message: string }[];
  const message = fields.length ? fields.map((field) => field.message).join(" ") : error?.message;

  function submit(event: FormEvent) {
    event.preventDefault();
    create.mutate({ name: folder, title: title.trim() });
  }

  return (
    <dialog ref={dialog} className="dialog" aria-labelledby="new-song-title" onClose={onClose}>
      <form onSubmit={submit}>
        <h2 id="new-song-title">New song</h2>
        <p className="hint">It starts as a short song with three parts that you can change.</p>
        <label className="field">
          <span>Title</span>
          <input
            value={title}
            maxLength={80}
            required
            autoFocus
            onChange={(event) => setTitle(event.target.value)}
          />
        </label>
        <label className="field">
          <span>Folder</span>
          <input
            value={folder}
            maxLength={60}
            required
            pattern="[a-z0-9\-]{1,60}"
            title="Lowercase letters, digits and dashes"
            onChange={(event) => setName(event.target.value)}
          />
          <small className="hint">Lowercase letters, digits and dashes.</small>
        </label>
        {message ? (
          <p className="field-error" role="alert">
            {message}
          </p>
        ) : null}
        <div className="actions">
          <button type="button" onClick={() => dialog.current?.close()}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={create.isPending}>
            Create song
          </button>
        </div>
      </form>
    </dialog>
  );
}
