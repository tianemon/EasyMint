// Runs on a fresh checkout, before npm ci. Only stable tags enter the public release workflow.
function checkReleaseTag(tag, pkg, lock) {
  if (!/^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u.test(tag)
      || tag !== "v" + pkg.version || pkg.version !== lock.version || pkg.version !== lock.packages?.[""]?.version) {
    throw new Error("A public tag must be vX.Y.Z and match package.json and both package-lock.json version fields");
  }
}

// Local preflight and the two publication channels must extract the same section.
function releaseNotes(tag, text) {
  const lines = text.split(/\r?\n/);
  const heading = /^##\s+(?:\[(v[^\]]+)\]|(v\S+))(?:\s|$)/;
  const start = lines.findIndex(line => {
    const match = heading.exec(line);
    return match && (match[1] ?? match[2]) === tag;
  });
  if (start < 0) throw Error("Missing changelog for " + tag);
  let end = start + 1;
  while (end < lines.length && !heading.test(lines[end])) end++;
  const body = lines.slice(start + 1, end).join("\n").trim();
  if (!body) throw Error("Empty changelog for " + tag);
  return body;
}

module.exports = { checkReleaseTag, releaseNotes };
if (require.main === module) {
  const fs = require("node:fs");
  const tag = process.argv[2] ?? process.env.GITHUB_REF_NAME;
  checkReleaseTag(tag, require("../package.json"), require("../package-lock.json"));
  const notes = releaseNotes(tag, fs.readFileSync(require.resolve("../CHANGELOG.md"), "utf8"));
  if (process.env.GITHUB_OUTPUT) {
    const end = "NOTES_" + require("node:crypto").randomUUID();
    fs.appendFileSync(process.env.GITHUB_OUTPUT, `notes<<${end}\n${notes}\n${end}\n`);
  }
  console.log(notes);
}
