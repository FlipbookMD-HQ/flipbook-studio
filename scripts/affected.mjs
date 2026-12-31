// Which tests a change can break. The quick check uses this; the full one always runs everything, so
// a rule here only has to be right most of the time. test/checks.test.ts keeps the rules complete.

const only = (...names) => names.map((name) => `${name}.spec.ts`);

/** One walk through each area, for files that every page uses. */
export const SMOKE = only(
  ...["studio", "create-deck", "edit-slide", "theme-editor", "songs", "song-walk", "videos", "video-walk"],
);
const SONG = only(
  ...["songs", "song-export", "song-long", "song-mixer", "song-notes", "song-recordings", "song-recovery"],
  ...["song-rules", "song-sounds", "song-tempo", "song-timeline", "song-walk", "sound", "video-linked-parts"],
);
const SCENE = only(
  ...["videos", "video-preview", "video-placing", "video-framing", "video-animating", "video-linked-parts"],
  ...["video-goal", "video-walk"],
);
const EDITOR = only(
  ...["edit-slide", "slide-list", "undo", "images", "violations", "click-to-source", "import", "duplicate"],
  ...["create-deck", "restore-slide", "presenter", "laser-qa", "studio"],
);
const HISTORY = only("history", "restore", "restore-slide", "compare", "undo");
const KITS = only(
  ...["theme-editor", "template-editor", "blueprint-editor", "media-kit", "kit-history", "kit-compare"],
  ...["draft-kit"],
);
const AI = only(
  ...["chat", "generate", "rewrite", "draft-kit", "providers", "task-models", "task-providers", "usage"],
  ...["settings"],
);
const TEAM = only("team-auth", "team-collab", "viewer-acls");

/** The first rule that fits counts. "all" runs every test, "smoke" one walk through each area. */
export const RULES = [
  [/^e2e\/(?<spec>[\w-]+\.spec\.ts)$/, "itself"],
  [/^test\//, []],
  [/^src\/ui\/song\/(NoteEditor|notes)\./, only("song-notes")],
  [
    /^src\/ui\/song\/(AddRecording|RecordingFields|recording|audio-files|import-audio)\./,
    only("song-recordings"),
  ],
  [/^src\/ui\/song\/(Mixer|Effects)\./, only("song-mixer")],
  [/^src\/ui\/song\/(SoundEditor|sounds|wave)\./, only("song-sounds")],
  [/^src\/ui\/song\/(PartEditor|Pattern)\./, only("song-rules", "song-notes")],
  [/^src\/ui\/song\/(tempo|TempoLine)\./, only("song-tempo", "song-timeline", "video-animating")],
  [/^src\/ui\/song\/(blocks|Timeline|parts)\./, only("song-timeline", "song-recordings", "song-tempo")],
  [/^src\/ui\/song\/(ExportDialog|exporting)\./, only("song-export", "video-export")],
  [/^src\/ui\/song\/(saving|editing|Unsaved|history)\./, only("songs", "song-recovery", "videos")],
  [/^src\/ui\/song\/LinkedPart\./, only("video-linked-parts")],
  [/^src\/(ui\/song\/|ui\/screens\/Song|server\/song|server\/recordings|shared\/recording)/, SONG],
  [/^src\/(ui\/video\/SendToDeck|server\/send-video)/, only("video-send")],
  [/^src\/(ui\/video\/ExportVideos|server\/video-export)/, only("video-export", "video-walk")],
  [/^src\/ui\/video\/(AnimationPanel|animations|Keyframes|Movement)\./, only("video-animating")],
  [/^src\/ui\/video\/(CameraTool|camera|FormatSettings)\./, only("video-framing")],
  [/^src\/(ui\/video\/|ui\/screens\/Video|server\/video|shared\/(video|scene-parts))/, SCENE],
  [/^src\/ui\/screens\/(Version|HistoryPanel|DiffView)/, HISTORY],
  [/^src\/server\/(history\/|journal)|^src\/ui\/undo\./, HISTORY],
  [/^src\/ui\/screens\/(Chat|Ai|ProposalReview|Provider|Settings|TaskModel|GenerateProgress|FromFile)/, AI],
  [
    /^src\/(ui\/(ai|modelMarks)\.|server\/(ai|llm)\/|server\/(providers|settings|sources|import)|shared\/(chat|task)Models)/,
    [...AI, ...only("import")],
  ],
  [/^src\/ui\/screens\/(Blueprint|Draft|Group|Grid|Kit|Media|Template|Theme)/, KITS],
  [/^src\/(server\/kits|shared\/(blueprintModel|cssTokens|groupModel|templateFields))/, KITS],
  [/^src\/(server\/auth\/|ui\/auth\.|ui\/screens\/(Account|Login|SetupAdmin|Team))/, TEAM],
  [
    /^src\/(server\/(exports|present|cover-preview)|ui\/screens\/(Speaker|DeckActions))/,
    [...only("present-export", "presenter", "laser-qa", "studio")],
  ],
  [/^src\/ui\/(images|sourceText)\./, EDITOR],
  [
    /^src\/ui\/screens\/(Deck|Slide|Images|InsertImage|Markdown|NewDeck|Duplicate|Violations|StageCanvas|ToolRail|UndoControls|ConflictDialog)/,
    EDITOR,
  ],
  [
    /^src\/server\/(assets|decks|drafts|temp-decks|workspace|replace-files|project-files)/,
    [...EDITOR, ...SMOKE],
  ],
  [
    /^src\/ui\/(styles\.css|express-theme\.css|api\.ts|pwa\.ts|public\/)|^src\/ui\/screens\/(Shell|WorkspaceScreen)/,
    "smoke",
  ],
  [/^src\/(server\/(app|errors|guard|jobs|launcher|main|paths)|shared\/api)\.ts$/, "smoke"],
];

/** Files that no test looks at: only their format is checked. */
export const isDoc = (file) =>
  /^([^/]+\.md|docs\/.*|LICENSE|\.github\/.*|\.gitignore)$/.test(file) && !/^fixtures\//.test(file);

/** `specs` is null when every browser test has to run. `units` is "all", "changed" or "none". */
export function affected(files) {
  const real = files.filter((file) => !isDoc(file));
  const found = new Set();
  let all = false;
  for (const file of real) {
    const rule = RULES.find(([pattern]) => pattern.test(file));
    if (!rule || rule[1] === "all") all = true;
    else if (rule[1] === "itself") found.add(file.replace(/^e2e\//, ""));
    else for (const spec of rule[1] === "smoke" ? SMOKE : rule[1]) found.add(spec);
  }
  // Vitest follows imports, but not files that a test reads, such as styles and fixtures.
  const isRead = real.some((file) => !/^(src|test|e2e)\/.*\.tsx?$/.test(file));
  const units = !real.length ? "none" : isRead ? "all" : "changed";
  return { docsOnly: !real.length, units, specs: all ? null : [...found].sort() };
}
