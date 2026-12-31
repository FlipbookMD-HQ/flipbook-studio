# Flipbook Studio

![Flipbook Studio](docs/logo.svg)

**Make slide decks from Markdown, in an editor that runs on your own computer.**

Studio is the visual editor for [Flipbook MD](https://github.com/FlipbookMD-HQ/flipbook-md). Your decks stay plain files in a folder you choose, so they work with the `flipbook` command line too, and you can keep them in git. Nothing is uploaded anywhere. AI is optional. A model can run on your own machine, or you can connect Claude, OpenAI, or another HTTPS service and choose a model for each task.

> **Version 0.7.0.** [What is new](docs/release-notes-v0.7.0.md). [Report a problem](https://github.com/FlipbookMD-HQ/flipbook-studio/issues).

## Quick start

You need [Node.js](https://nodejs.org) 22.12 or newer. Check with `node --version`.

**1. Install Studio**

```sh
npm install -g https://github.com/FlipbookMD-HQ/flipbook-studio/releases/latest/download/flipbook-studio.tgz
```

**2. Open a folder for your decks**

```sh
mkdir -p ~/decks
flipbook-studio ~/decks
```

Studio opens in your browser. Keep the terminal open while you work, and press **Ctrl+C** in it to stop Studio.

Chrome or Edge can install that window from the address bar while Studio is running. The installed app talks to this computer's server. Stopping Studio closes the work, and each `--port` is its own installed app.

**3. Make your first deck**

Click **New deck**, give it a title, and start writing. Each slide has a form, a Markdown editor and a live preview. Changes are saved as files in `~/decks`.

## What you can do

- **Write slides** with a form or Markdown and see them as you type. Add, reorder and delete slides, and undo any change.
- **Add images and GIFs** by uploading, dropping or pasting them.
- **Start from a document** you already have: a Markdown, text or Word file.
- **Style your decks** with themes, layouts on a 3×3 grid, and media kits that bundle a look with rules (a blueprint) Studio checks while you edit.
- **Present** full screen, or **export** a PNG carousel for Instagram, X or LinkedIn, or an MP4 video.
- **Make music** from simple rules, hear every change, and export it as audio. See [Your first song](docs/first-song.md).
- **Duplicate** a deck or a kit to try a variation without touching the original.
- **Save versions** of a deck with a short note, and see its past versions (uses git).
- **Use AI, if you want:** rewrite a slide, generate a whole deck, draft a theme or kit, or chat about your deck. Every AI change is shown first, and you accept or reject it.

## Optional setup

### Exporting carousels and videos

Exports need a browser engine, and videos also need ffmpeg. Install them once:

```sh
npx playwright install chromium     # for PNG carousels and videos
brew install ffmpeg                 # for videos (macOS; use your package manager on Linux)
```

If one is missing, Studio tells you when you export.

### AI with a local model

Studio works with [Ollama](https://ollama.com), [LM Studio](https://lmstudio.ai), or any server that speaks the OpenAI API. For example, with Ollama:

```sh
ollama pull llama3.1
```

Then in Studio open **Settings**, pick **Ollama**, choose the model and click **Test**. Until a model is set up, AI buttons are turned off and link to Settings.

Model lists show only models that can chat, so embedding, speech and image models (such as `nomic-embed-text`) don't appear. A model you saved earlier that can't chat is marked **not a chat model** in Settings.

### Paid providers (Claude, OpenAI and others)

You can also connect a hosted service with your own API key, to use a stronger model than the one you run locally:

1. Open **Settings → Providers** and click **Add a provider**.
2. Choose **Anthropic (Claude)**, **OpenAI**, or **Other (OpenAI-compatible)**. For **Other**, also enter the service's base URL, such as `https://openrouter.ai/api/v1`. It must use `https://` (plain `http://` is accepted only for a server on this machine).
3. Paste your API key and click **Add**. Studio lists the provider's chat models. Pick one and click **Test** to see a short reply, how long it took, and the tokens it used, or the exact error (wrong key, no credit, rate limit, network).

You can add one Anthropic provider, one OpenAI provider, and any number of other services. **Replace key** changes a key, and **Remove** deletes the provider and its key.

**Where keys are stored.** Keys are kept only on this machine, in Studio's settings file, `settings.json` in the settings folder (see [Where things are stored](#where-things-are-stored); on macOS that's `~/Library/Application Support/flipbook-studio/settings.json`). The file has mode `0600` and its folder `0700`, so only your user can read them. Keys are never written into a deck or a workspace folder. After you save a key, Studio shows it only as a hint such as `sk-…a1b2`, never in full, and it replaces keys with their hints in error messages and logs.

**What is sent where.**

- Each key goes only to its own provider's base URL. Studio never follows a redirect from a provider, so a key can't be passed on to another host.
- Listing models and **Test** send only the key and a fixed one-line test prompt. They never send deck content.
- Adding a provider changes no AI task. Rewriting, generating, drafting and chat still use your local model, so **nothing from your decks is sent to a paid provider until you assign a task to it**. Assign one under **Settings → Model for each task**.

## Guides

<details>
<summary><strong>Images</strong></summary>

A deck's images live in its `assets/` folder. A single-file deck uses the `assets/` folder next to it, shared with the other single-file decks there.

- **Deck screen → Images:** upload PNG, JPEG, GIF, WebP or SVG files up to 8 MB. Names become lowercase with dashes, and a taken name gets `-2`, `-3` and so on, so nothing is overwritten. Each image shows the slides that use it, and Studio asks before deleting one that's in use.
- **Slide editor → Insert image:** pick or upload an image, write its alt text, then insert it at the cursor or replace the slide's first image.
- **Drop or paste** an image into the Markdown editor to upload and insert it in one step.

</details>

<details>
<summary><strong>Start from a file</strong></summary>

**New deck → From a file** turns a Markdown (`.md`), text (`.txt`) or Word (`.docx`) file of up to 25 MB into a deck. Text files must be UTF-8. Old `.doc` files, password-protected Word files and PDFs aren't supported.

Studio first shows what it found: the title, the sections, the images it will keep and anything it will leave out. Nothing is created until you choose:

- **Import as is:** no AI needed. Each heading becomes a slide with the words unchanged. Lists, bold and italic text, links, tables and images come across.
- **Convert with AI:** your model reshapes the content into the media kit's slide types, keeping the facts, order and language.

</details>

<details>
<summary><strong>Songs</strong></summary>

Songs live in the same folder as your decks. A song is a folder with a `project.yml` and a `track.score.yml`, or a single `<name>.score.yml` file. [Your first song](docs/first-song.md) goes from an empty folder to a finished file.

- **Notes can be written by hand.** Under the pattern of a part, **Edit the notes by hand** turns what the rules play into single notes. Draw, move and stretch them on a grid, choose several with Shift, and set how hard they are played. Notes outside the scale are allowed and marked. Everything also works with the keyboard, and **Go back to the rules** brings the rules back.
- **The tempo can change** along the song. On the timeline, **Add a tempo change** puts a point on the tempo line. Drag it up or down for the speed and sideways for the place, or use the arrow keys. A change happens at once or little by little, and every part follows it.
- **Recordings, such as a voice, can be parts.** **Add a recording** on the timeline takes any sound file that your browser can read, up to 300 seconds and 100 MB; WAV and MP3 always work. Studio stores it as WAV in the project's `assets` folder, so it goes with the project. Drag it to move it, and drag its edges to cut it; the file itself stays whole. It keeps its speed when the tempo changes. In the mixer it has a volume, pan and effects like any part. A scene can follow how loud it is, but it has no notes.
- **Effects** shape a whole part: open **Effects** on the part in the mixer and add up to four filters, echoes and reverbs. The sound goes through them from top to bottom. Move, bypass or change them while the song plays.
- **Export** writes `track.wav`, `track.mid` and `beats.json` to the song's `build/` folder, or to `build/<name>/` for a single file. They are the same files that `flipbook score export` makes with the same version of Flipbook Score.
- **Muted parts are left out** of the export. Solo changes only what you hear in Studio.
- **Cancelling is safe:** the files of the last export stay complete.

</details>

<details>
<summary><strong>Videos</strong></summary>

A video is a Flipbook Motion project: a folder with a `project.yml` that names a scene (`*.scene.yml`) and, usually, a song. **New video** starts one from an example that already works.

- **Play** (or Space) shows the scene with its song, in 9:16, 16:9 or both. The scene follows the open song, so nothing has to be exported while you work. Changes show at once, also while it plays.
- **Build the scene by hand.** Add text, shapes, lights, groups, pictures (`.png`, `.jpg`, `.webp`, up to 20 MB) and characters (`.glb`, up to 100 MB). Files are copied into the project's `assets` folder. Click an object in the picture, or choose it in the list, then drag, resize or turn it. Another click takes the object behind. In 3D, the three arrows move it along one axis.
- **With the keyboard:** choose an object in the list, go to a handle with Tab and use the arrow keys. Shift makes larger steps. In the list, Alt with the up and down arrows changes the order, and Delete removes.
- **One format:** choose “Only 9:16” or “Only 16:9” above the list. Choosing 9:16 or 16:9 above the pictures does the same. A new place, size or visibility then counts only there, and the list says which objects differ. “Use the shared values” takes that back. An animated position is always the same in both formats.
- **Camera:** in one format, turn, move or zoom the view of what is in 3D, with the pointer, the arrow keys or numbers. A format without its own camera says which one it uses.
- **Animations:** below an object's settings, let its position, turn, scale, visibility or color follow the beat, the notes of a part or how loud the music is. A character can also play its own movements on beats and notes. Only one animation can change a setting, and Studio offers what to do about a second one.
- **Keyframes:** they are on a timeline under the picture. Move the marker, then give a new value or drag the object, to change the keyframe there or add one. Drag keyframes to other times, or use the left and right arrows. They snap to the beat if you want. When the tempo of the song changes, Studio offers to move them with the beats.
- **Outside the picture:** the list and a line under the pictures name objects that are not seen at this moment. It is only a hint, because some scenes do this on purpose.
- **An object that an animation moves** cannot be dragged. Studio offers to move a group around it, or its whole movement.
- **On a slow computer** the preview leaves out pictures, never sound. The exported videos have every picture.
- **A part that the scene follows** can get another name in the song and the scene at once. Before you remove such a part, Studio lists its animations, which go with it. Both are one step for **Undo**. Other scenes of the project that use the part are named, not changed.
- **Export videos** saves your work, makes the music again and writes a vertical and a horizontal video into the project's `build` folder. You can choose one of them, or a smaller file. It needs ffmpeg and Chromium, and shows how to install what is missing. You can close the page: the export goes on, and the window shows it again. A cancelled or failed export leaves only complete videos. On the same computer, the files are the same as those of `flipbook motion export`.
- **Send to a deck** puts a finished video on a new slide or at the end of one that is there. If the deck already has it, you choose whether to replace it or keep both. One **Undo** in the deck takes it out again. A deck takes videos of up to 64 MB, and plays them without sound; the deck's own MP4 export has the sound.
- **Scene** and **Song** switch between the two. They share one Undo and one Save, and Studio never saves only half of a change.
- **A mistake in one file** does not stop you from working on the other. Studio shows the line and how to fix it, and leaves the file alone.
- **Studio shows the first scene** of a project, and says how many others there are.

</details>

<details>
<summary><strong>Duplicate decks and kits</strong></summary>

- **Decks:** **Duplicate** on a deck's card or screen saves a copy next to the original, named `<name>-copy`, and opens it. Exports in `dist/`, hidden files such as `.git`, and symlinks aren't copied.
- **Kits:** **Duplicate** on a theme, template, blueprint or media kit saves a copy in your library and opens it in its editor. The three built-in templates (`flow`, `cover`, `summary`) can't be duplicated.

</details>

<details>
<summary><strong>Undo and redo</strong></summary>

**Undo** and **Redo** in the top bar reverse the changes Studio made to the open deck, one at a time: slide saves, added, deleted or reordered slides, accepted AI edits, and image changes. Each button names its step, for example "Undo: Delete slide 3". Ctrl/Cmd+Z and Ctrl/Cmd+Shift+Z work too, outside text fields.

History keeps the last 50 steps per deck and is cleared when Studio stops. If a file was changed outside Studio, Studio won't undo over it and tells you which file changed. Kit editors keep their own undo.

</details>

<details>
<summary><strong>Version history (git)</strong></summary>

**History** in the deck's top bar saves a version of the deck with an optional note and lists its past versions, newest first, with the note, time, author and how many slides changed. Commits you made outside Studio that touch the deck are listed too. It needs git 2.30 or newer; without it, History is turned off and everything else works.

- **What gets committed:** only the deck's own files. For a folder deck, that's its folder (slides, `presentation.yml`, CSS, `assets/`, and so on) except `dist/`, `exports/`, `node_modules/` and `.flipbook-studio-tmp/`. For a single-file deck, it's the `.slide.md` file plus the images in the shared `assets/` folder that it uses. Your other staged and unstaged changes in the repository stay exactly as they were. If you partly staged a file inside the deck, Studio commits the file as it is on disk.
- **Not in a repository yet?** The first **Save version** offers to run `git init` in the deck's folder or in the workspace, and shows the path. Nothing happens unless you choose one, and no commit is made until you save a version. If the repository is above your workspace (for example, one in your home folder), History shows where versions go.
- **Your git setup applies:** Studio runs your `git` command, so your hooks, signing and other settings run as usual. A failing hook shows git's output. A command that waits for input (such as a signing passphrase prompt) stops after 30 seconds; commit those from a terminal instead.
- **Studio never pushes, pulls, amends or rewrites history,** never creates branches and never changes your git config. If git doesn't know your name and email, Studio asks once and passes them to git for each commit only.
- History isn't available for a deck in a git submodule, a bare repository, a path that's ignored or stored with Git LFS, or a repository git won't open (`safe.directory`). It says why.

</details>

<details>
<summary><strong>AI features</strong></summary>

- **Rewrite a slide:** **AI** in the slide editor can shorten, expand, translate or follow your instruction. Save your edits first. The result shows as a diff, and nothing changes until you accept it.
- **Generate a deck:** **New deck → Generate with AI** writes a whole deck from a topic or pasted text with a media kit. Slides appear as they're written, then Studio fixes the ones that break the kit's rules. Cancelling leaves nothing behind.
- **Draft a kit piece:** **Draft with AI** in Kits drafts a theme, template, blueprint or media kit from a description. You review it before anything is saved.
- **Chat:** the chat panel under the slide editor answers questions about the open deck. Ask for a change ("split slide 3 into two") and accept or reject each proposed edit.
- **A model per task:** **Settings → Model for each task** lets you pick, say, a small fast model for rewrites and a bigger one for whole decks. Each AI button shows the model it will use.

</details>

## Reference

### Command

```
flipbook-studio [folder] [--port <n>] [--no-open] [--library <dir>]
```

| Option            | What it does                                                                        |
| ----------------- | ----------------------------------------------------------------------------------- |
| `[folder]`        | Folder with your decks. Defaults to the current folder.                             |
| `--port <n>`      | Port to try first (default 4321; Studio picks a free one when it's busy).           |
| `--no-open`       | Print the address without opening a browser.                                        |
| `--library <dir>` | Where your themes, templates and kits are kept. Defaults to `~/Documents/flipbook`. |

Studio only listens on `127.0.0.1`, so other computers can't reach it.

### Where things are stored

| What                                                   | Where                                                                                                                            |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| Your decks and songs                                   | The folder you open                                                                                                              |
| Themes, templates, blueprints and kits                 | `~/Documents/flipbook` (or `--library`, or `FLIPBOOK_HOME`)                                                                      |
| Settings, including the AI model and provider API keys | `~/Library/Application Support/flipbook-studio` on macOS, `~/.config/flipbook-studio` on Linux (or `FLIPBOOK_STUDIO_CONFIG_DIR`) |
| Temporary files during imports and AI runs             | `.flipbook-studio-tmp/` in the open folder, cleaned up automatically                                                             |

The settings file is readable only by you, because it can hold API keys.

### Update or uninstall

Run the install command again to update. To uninstall:

```sh
npm uninstall -g @flipbook-md/studio
```

To try a specific version without installing it, use its link from the [releases page](https://github.com/FlipbookMD-HQ/flipbook-studio/releases):

```sh
npx https://github.com/FlipbookMD-HQ/flipbook-studio/releases/download/v0.8.0/flipbook-studio.tgz ~/decks
```

### Troubleshooting

| Studio says                           | What to do                                                                            |
| ------------------------------------- | ------------------------------------------------------------------------------------- |
| The folder is missing or not a folder | Check the path, or create the folder first (exit code 2).                             |
| The library isn't writable            | Pick another one with `--library` (exit code 3).                                      |
| No port is available                  | Close other servers, or try `--port` (exit code 4).                                   |
| An export needs Chromium or ffmpeg    | Install them as shown in [Exporting](#exporting-carousels-and-videos).                |
| An AI button is turned off            | Set up a model in **Settings** (see [AI with a local model](#ai-with-a-local-model)). |
| History is turned off                 | Install git 2.30 or newer, then restart Studio.                                       |

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) to build Studio from source, run the tests or cut a release. Studio is built on [`@flipbook-md/core`](https://github.com/FlipbookMD-HQ/flipbook-md-core), the same library as the `flipbook` CLI.
