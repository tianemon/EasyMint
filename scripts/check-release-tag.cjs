// Runs on a fresh checkout, before npm ci. Only stable tags enter the public release workflow.
function checkReleaseTag(tag, pkg, lock) {
  if (!/^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u.test(tag)
      || tag !== "v" + pkg.version || pkg.version !== lock.version || pkg.version !== lock.packages?.[""]?.version) {
    throw new Error("A public tag must be vX.Y.Z and match package.json and both package-lock.json version fields");
  }
}

module.exports = { checkReleaseTag };
if (require.main === module) {
  checkReleaseTag(process.env.GITHUB_REF_NAME, require("../package.json"), require("../package-lock.json"));
}
