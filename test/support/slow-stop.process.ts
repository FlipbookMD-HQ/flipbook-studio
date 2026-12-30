// US-88: a program on a slow computer. It needs two seconds to stop.
process.on("message", (work: { do: string } | "cancel") => {
  if (work === "cancel") setTimeout(() => process.exit(0), 2000);
  else if (work.do === "check") process.send!({ missing: [] }, () => process.exit(0));
  else process.send!({ step: "16x9", done: 1, total: 10 });
});
