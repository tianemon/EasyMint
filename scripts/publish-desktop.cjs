// The matrix checks each installer and its updater metadata before upload.
// The publisher verifies the merged set and the actual GitHub draft before tagging.
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const path = require("node:path");
const { platformFiles } = require("./verify-release-assets.cjs");

async function checkDraft(folder, files, assets) {
  if (assets.length !== files.length) throw Error("Wrong number of draft assets");
  const uploaded = new Map(assets.map(a => [a.name, a]));
  for (const name of files) {
    const asset = uploaded.get(name);
    const file = path.join(folder, name);
    if (asset?.state !== "uploaded" || asset.size !== fs.statSync(file).size) {
      throw Error("Missing or incomplete draft asset: " + name);
    }
    const hash = createHash("sha256");
    for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
    if (asset.digest !== "sha256:" + hash.digest("hex")) throw Error("Draft digest mismatch: " + name);
  }
}

function github(...args) {
  return execFileSync("gh", args, { encoding: "utf8" }).trim();
}

async function publish(env, preflight, gh = github, dir = "dist-electron") {
  const { GITHUB_SHA: sha, GITHUB_REPOSITORY: repo, RELEASE_TAG: tag, RELEASE_NOTES: notes } = env;
  if (env.GITHUB_REF !== "refs/heads/main" || !/^[a-f0-9]{40}$/.test(sha) || tag !== "v" + require("../package.json").version) {
    throw Error("Unexpected release candidate");
  }
  const api = route => JSON.parse(gh("api", "repos/" + repo + "/" + route));
  const checkTip = () => {
    if (api("git/ref/heads/main").object.sha !== sha) throw Error("main has moved. Verify the new candidate.");
  };
  checkTip();
  // On retry only the draft for this exact candidate may be reused.
  const ref = "refs/tags/" + tag;
  const existing = gh("api", "repos/" + repo + "/git/matching-refs/tags/" + tag, "--jq",
    '.[] | select(.ref == "' + ref + '") | .object.sha');
  const releases = gh("api", "--paginate", "repos/" + repo + "/releases?per_page=100",
    "--jq", '.[] | select(.tag_name == "' + tag + '") | @json');
  const draft = releases && JSON.parse(releases);
  if (existing && existing !== sha) throw Error("Tag already points to another commit");
  if (draft && (!draft.draft || draft.prerelease || draft.target_commitish !== sha)) {
    throw Error("Refusing to overwrite an existing release or another candidate's draft");
  }
  if (existing && !draft) throw Error("Version already tagged; inspect before retrying");
  if (preflight) return;

  const files = [["darwin", "arm64"], ["win32", "x64"], ["linux", "x64"]]
    .flatMap(([platform, arch]) => platformFiles(platform, arch, tag.slice(1)));
  require("node:assert/strict").deepEqual(fs.readdirSync(dir).sort(), files.slice().sort());
  for (const file of files) {
    const stat = fs.lstatSync(path.join(dir, file));
    if (!stat.isFile() || !stat.size) throw Error("Missing release file: " + file);
  }
  if (!notes?.trim()) throw Error("Missing release notes");
  if (!draft) gh("release", "create", tag, "--repo", repo, "--draft", "--target", sha, "--title", tag, "--notes", notes);
  const view = () => JSON.parse(gh("release", "view", tag, "--repo", repo, "--json", "isDraft,isPrerelease,tagName,targetCommitish,assets"));
  const checkCandidate = () => {
    const candidate = view();
    if (!candidate.isDraft || candidate.isPrerelease || candidate.targetCommitish !== sha || candidate.tagName !== tag) {
      throw Error("Unexpected draft target");
    }
    return candidate;
  };
  checkCandidate();
  gh("release", "upload", tag, "--repo", repo, "--clobber", ...files.map(name => path.join(dir, name)));
  await checkDraft(dir, files, checkCandidate().assets);
  checkTip();
  if (!existing) gh("api", "--method", "POST", "repos/" + repo + "/git/refs", "-f", "ref=" + ref, "-f", "sha=" + sha);
  if (api("git/ref/tags/" + tag).object.sha !== sha) throw Error("Wrong public tag target");
  gh("release", "edit", tag, "--repo", repo, "--draft=false", "--latest");
  const result = view();
  if (result.isDraft || result.isPrerelease || result.tagName !== tag) throw Error("Release was not published");
  console.log("Published", tag, sha, files.length, "assets");
}

module.exports = { checkDraft, publish };
if (require.main === module) {
  publish(process.env, process.argv.includes("--preflight")).catch(err => {
    console.error(err.message);
    process.exitCode = 1;
  });
}
