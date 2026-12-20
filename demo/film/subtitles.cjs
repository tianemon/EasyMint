const fs = require("node:fs");
const path = require("node:path");
const gufa = process.env.EM_FILM_CASE === "gufa";
const { chapters, duration } = require(gufa ? "./gufa.cjs" : "./guide.cjs");
const time = (s) => new Date(Math.round(s * 1000)).toISOString().slice(11, 23);
for (const [column, lang] of [
  [1, "zh"],
  [2, "en"],
]) {
  const cues = chapters.map((row, i) => {
    const end = chapters[i + 1]?.[0] ?? duration;
    if (!row[column] || end <= row[0]) throw Error("Invalid cue " + i);
    return [time(row[0]) + " --> " + time(end), row[column], "", ""].join("\n");
  });
  fs.writeFileSync(
    path.join(
      process.argv[2],
      (gufa ? "gufa-guide." : "bakery-guide.") + lang + ".vtt",
    ),
    "WEBVTT\n\n" + cues.join(""),
  );
}
