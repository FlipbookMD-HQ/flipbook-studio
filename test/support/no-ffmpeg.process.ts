// US-88: a computer without ffmpeg.
process.on("message", () => {
  const missing = [
    { code: "FFMPEG_MISSING", message: "Export needs ffmpeg.", hint: "Run: brew install ffmpeg" },
  ];
  process.send!({ missing }, () => process.exit(0));
});
