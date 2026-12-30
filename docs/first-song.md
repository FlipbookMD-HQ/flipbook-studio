# Your first song

Make a short song in Studio, from an empty folder to a finished audio file. You need no text editor and no other music program.

A song in Studio is a set of rules. You choose how a part moves and how it sounds, and Studio plays the notes that come out. The same song always gives the same music.

## 1. Create it

1. Start Studio in a folder of your choice: `flipbook-studio ~/songs`.
2. Click **+ New song**, type a title such as `Sunrise`, and click **Create song**.

You get a song that already plays, with three parts: a kick, a bass and a lead. Press **Play**. It can keep playing while you change things, and each change is heard a moment later.

At the top you can change the **Tempo**, the **Scale**, the length (up to 300 seconds) and the **Seed**. Another seed gives other notes from the same rules. To make the song faster or slower on the way, use the tempo line at the top of the timeline.

## 2. Change the rules

Click a part, such as `lead`. The picture shows its notes.

- **Rhythm** says when it plays. Move **Hits** for more or fewer notes.
- **Melody** says which notes. **Walk** moves in small steps, and **Written notes** plays exactly what you type.
- **New variation** tries another seed for this part only. The ones you tried stay in the list, so you can go back.

**Add a part** makes a new one, and **Copy part** starts from one you like.

## 3. Shape the sound

Under **Sounds**, choose a sound and move its controls. The picture shows its wave, and **Try a note** plays it alone. If two parts use the same sound, both change.

## 4. Arrange it

The **Timeline** shows when each part plays. A song is more interesting when not everything plays all the time.

- Drag a block to move it, or drag its ends to make it shorter or longer.
- **Copy block** plays the same phrase again later.
- To work on one place, turn on **Repeat** and choose the bars.

## 5. Mix it

In the **Mixer**, set the **Volume** and **Pan** of each part.

- **Mute** leaves a part out. It is also left out of the exported file.
- **Solo** lets you listen to some parts alone. It changes only what you hear now, never the file.
- If the song is too loud, Studio says by how much. Nothing distorts, but the whole song is turned down, so lower the loudest parts.

## 6. Save and export

Click **Save**, then **Export**. The window tells you about muted parts and loudness before it starts, and shows how far the export is. A long song takes a few seconds; you can close the window meanwhile, and the export goes on. You get three files:

| File         | What it is                                     |
| ------------ | ---------------------------------------------- |
| `track.wav`  | The audio                                      |
| `track.mid`  | The notes, to open in other music programs     |
| `beats.json` | The time of every beat and note, for animation |

They are in the `build` folder inside the song's folder. A song that is a single file, such as `band.score.yml`, uses `build/band` next to your other files' exports. Exporting again replaces all three. If you cancel, or if something goes wrong, the files of the last export stay as they were.

## Use it from the command line

The [`flipbook` command](https://github.com/FlipbookMD-HQ/flipbook-md) makes the same audio, byte for byte, when it uses the same version of Flipbook Score:

```sh
npm install -g flipbook-md @flipbook-md/score
flipbook score export ~/songs/sunrise
```

## Put it in a video

A video has a song of its own. In Studio, click **New video**: it starts from an example that already moves with its music. **Song** opens the music, with the same tools as here, and **Scene** opens the picture. Add objects, let them follow the beat, and click **Export videos** for a vertical and a horizontal video with sound.

A video is a [Flipbook Motion](https://github.com/FlipbookMD-HQ/flipbook-motion) project, so `flipbook motion preview` and `flipbook motion export` work with the same folder.
