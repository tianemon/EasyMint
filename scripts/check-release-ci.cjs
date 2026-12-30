// Read existing Actions evidence; never dispatch a run or reuse a PR merge build.
const { execFileSync } = require("node:child_process");
const { isDeepStrictEqual } = require("node:util");

function equivalentInputs(paths, read) {
  for (const file of paths) {
    if (file.startsWith("docs/") || file.startsWith("guides/") || /^[^/]+\.md$/.test(file)) continue;
    if (file !== "package.json" && file !== "package-lock.json") return false;
    const stripped = raw => {
      const data = JSON.parse(raw);
      delete data.version;
      if (file === "package-lock.json") delete data.packages[""].version;
      return data;
    };
    if (!isDeepStrictEqual(stripped(read("base", file)), stripped(read("head", file)))) return false;
  }
  return true;
}

function candidateRun(runs, sha, repository) {
  return runs.filter(run =>
    run.head_sha === sha && run.head_repository?.full_name === repository &&
    (run.event === "push" || run.event === "workflow_dispatch")
  ).sort((a, b) => b.id - a.id)[0];
}

function verifyCI(repository) {
  const git = (...args) => execFileSync("git", args, { encoding: "utf8" });
  const sha = git("rev-parse", "HEAD").trim();
  const runs = query => JSON.parse(execFileSync("gh", ["api",
    `repos/${repository}/actions/workflows/ci.yml/runs?${query}`,
  ], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 })).workflow_runs;
  const exact = candidateRun(runs("head_sha=" + sha), sha, repository);
  if (exact) {
    if (exact.conclusion !== "success") throw Error(`Candidate CI ${exact.conclusion ?? exact.status}: ${exact.html_url}`);
    return exact;
  }

  // A docs-only push may not have a run. Compare the trees, including runtime
  // Markdown. Only this exceptional path needs to fetch an additional revision.
  const [prior] = runs("branch=main&event=push&status=success&per_page=1");
  if (prior?.head_repository?.full_name === repository && prior.conclusion === "success" &&
      /^[0-9a-f]{40}$/.test(prior.head_sha)) {
    const base = prior.head_sha;
    git("fetch", "--no-tags", "--depth=1", "--filter=blob:none", "origin", base);
    const paths = git("diff", "--name-only", "--no-renames", "-z", base, sha).split("\0").filter(Boolean);
    if (equivalentInputs(paths, (side, file) => git("show", (side === "base" ? base : sha) + ":" + file))) {
      return prior;
    }
  }
  throw Error("No successful CI for these inputs. Verify the candidate branch before releasing " + sha);
}

module.exports = { candidateRun, equivalentInputs };
if (require.main === module) {
  const run = verifyCI(process.env.GITHUB_REPOSITORY);
  console.log("Reusing CI", run.head_sha, run.html_url);
}
