#!/usr/bin/env node
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs, { createReadStream } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";

const NIGHTLY_TAG = /^v\d+\.\d+\.\d+-nightly\.\d{8}\.\d+$/;
// Option sets that together run every patch both on and off, each tool option alone, every replacement
// variant, and the longest replacements (the patched bundle must not grow). Checking all ~4,600 distinct
// combinations would take ~18 min per nightly for little extra coverage.
export const PROFILES = [
  {},
  { T3_COLLAPSE: "ok-rows", T3_TOOLS: "small,box,short" }, // the maintainer's own options
  { T3_COLLAPSE: "ok-rows", T3_TOOLS: "small,box,short", T3_THOUGHTS: "italic,small,strong-line", T3_QUESTIONS: "heading-size,heading-color,detail-size,detail-color" },
  { T3_COLLAPSE: "turns,groups,thinking,rows,subagents", T3_THOUGHTS: "plain" },
  { T3_COLLAPSE: "rows" },
  { T3_COLLAPSE: "thinking" },
  { T3_COLLAPSE: "ok-rows,thinking" },
  { T3_TOOLS: "small" },
  { T3_TOOLS: "box" },
  { T3_TOOLS: "short" },
  { T3_QUESTIONS: "heading-size" },
  { T3_QUESTIONS: "heading-color" },
  { T3_QUESTIONS: "detail-size" },
  { T3_QUESTIONS: "detail-color" },
];

export const profileLabel = (env) =>
  Object.entries(env).map(([key, value]) => `${key}=${value}`).join(" ") || "defaults";
const STATE_LIMIT = 200;
const DEFAULT_REF = "refs/heads/main";

export function nightlyReleases(releases) {
  return releases
    .filter((release) => !release.draft && NIGHTLY_TAG.test(release.tag_name))
    .sort((a, b) => Date.parse(b.published_at) - Date.parse(a.published_at));
}

export function selectReleases(releases, state, event, requestedTag) {
  if (requestedTag) {
    if (!NIGHTLY_TAG.test(requestedTag)) throw new Error(`Not a T3 nightly tag: ${requestedTag}`);
    const release = releases.find((item) => item.tag_name === requestedTag);
    if (!release) throw new Error(`Nightly release not found: ${requestedTag}`);
    return [release];
  }
  if (event === "push") return releases.slice(0, 3);
  if (event === "schedule" && state.cursorTag) {
    const cursor = releases.findIndex((item) => item.tag_name === state.cursorTag);
    if (cursor < 0) throw new Error(`Saved nightly cursor ${state.cursorTag} is missing from release history; refusing to skip builds`);
    return releases.slice(0, cursor);
  }
  return releases.slice(0, 1);
}

export function nextCursor(state, selected, event, requestedTag) {
  if (!requestedTag && selected[0] && (event === "schedule" || !state.cursorTag)) {
    return selected[0].tag_name;
  }
  return state.cursorTag ?? null;
}

// Records that the schedule is alive. The local re-apply job warns when lastScheduledAt gets old, so a
// schedule GitHub silently stopped running is noticed. Only scheduled runs count; a push run starts the
// clock when there is none yet, so a schedule that never fires is noticed too.
export function markScheduled(state, event, now = new Date()) {
  if (event === "schedule" || (event === "push" && !state.lastScheduledAt)) state.lastScheduledAt = now.toISOString();
  return state;
}

function api(token, repo, endpoint, options = {}) {
  return fetch(`https://api.github.com/repos/${repo}${endpoint}`, {
    ...options,
    headers: {
      accept: "application/vnd.github+json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      "x-github-api-version": "2022-11-28",
      ...options.headers,
    },
  }).then(async (response) => {
    if (!response.ok) throw new Error(`GitHub API ${endpoint}: ${response.status} ${await response.text()}`);
    return response.status === 204 ? null : response.json();
  });
}

async function listReleases(token, repo, stopTag) {
  const releases = [];
  for (let page = 1; ; page++) {
    const batch = await api(token, repo, `/releases?per_page=100&page=${page}`);
    releases.push(...batch);
    if (batch.length < 100 || (stopTag && batch.some((release) => release.tag_name === stopTag))) break;
  }
  return nightlyReleases(releases);
}

async function downloadArchive(token, repo, release, directory) {
  const version = release.tag_name.slice(1);
  const expectedName = `T3-Code-${version}-arm64.zip`;
  const asset = release.assets.find((item) => item.name === expectedName);
  if (!asset) throw new Error(`${release.tag_name} is missing ${expectedName}`);
  if (!asset.digest?.startsWith("sha256:")) throw new Error(`${expectedName} has no GitHub SHA-256 digest`);

  const zipPath = path.join(directory, expectedName);
  const response = await fetch(asset.browser_download_url);
  if (!response.ok || !response.body) throw new Error(`Download ${expectedName}: HTTP ${response.status}`);
  await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(zipPath));

  const hash = createHash("sha256");
  for await (const chunk of createReadStream(zipPath)) hash.update(chunk);
  const digest = hash.digest("hex");
  if (digest !== asset.digest.slice("sha256:".length)) throw new Error(`${expectedName} failed SHA-256 verification`);

  const asarPath = path.join(directory, "app.asar");
  const member = "T3 Code (Nightly).app/Contents/Resources/app.asar";
  const output = fs.openSync(asarPath, "w");
  try {
    const result = spawnSync("unzip", ["-p", zipPath, member], {
      stdio: ["ignore", output, "inherit"],
    });
    if (result.error) throw result.error;
    if (result.status !== 0 || fs.statSync(asarPath).size === 0) {
      throw new Error(`Could not extract ${member} from ${expectedName}`);
    }
  } finally {
    fs.closeSync(output);
    fs.rmSync(zipPath, { force: true });
  }
  return asarPath;
}

function dryRun(script, asar, options = {}) {
  const env = { ...process.env, T3_APP: asar };
  for (const key of ["T3_COLLAPSE", "T3_TOOLS", "T3_THOUGHTS", "T3_QUESTIONS", "T3_DRY_RUN_OUT"]) delete env[key];
  Object.assign(env, options);
  const result = spawnSync(process.execPath, [script, "dry-run"], {
    encoding: "utf8",
    env,
  });
  if (result.error) throw result.error;
  return {
    passed: result.status === 0,
    // Without the log timestamps, identical failures across option sets group together in the issue.
    output: `${result.stdout ?? ""}${result.stderr ?? ""}`.replace(/^\S+Z /gm, "").trim(),
  };
}

// Dry-run with one option set, then `node --check` each patched script.
export function checkProfile(script, asar, env, directory) {
  const out = path.join(directory, "patched.mjs");
  const outputs = [out, `${out}.start.js`];
  if (env.T3_QUESTIONS) outputs.push(`${out}.questions.mjs`);
  for (const file of outputs) fs.rmSync(file, { force: true });
  const result = dryRun(script, asar, { ...env, T3_DRY_RUN_OUT: out });
  if (!result.passed) return result;
  for (const file of outputs) {
    if (!fs.existsSync(file)) return { passed: false, output: `dry-run passed but did not write ${path.basename(file)}: ${result.output}` };
    const syntax = spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
    if (syntax.error) throw syntax.error;
    if (syntax.status !== 0) {
      return { passed: false, output: `${path.basename(file)} is not valid JavaScript:\n${syntax.stderr.trim()}` };
    }
  }
  return result;
}

// A failure the patch itself causes (as opposed to a download or checker problem).
export function isPatchFailure(result) {
  return /matched \d+x, expected \d+x|grew by \d+ bytes|not valid JavaScript/.test(result.output);
}

async function openOrUpdateIssue(token, repo, tag, patchSha, failures) {
  const label = await fetch(`https://api.github.com/repos/${repo}/labels/t3-compatibility`, {
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${token}`,
      "x-github-api-version": "2022-11-28",
    },
  });
  if (label.status === 404) {
    await api(token, repo, "/labels", {
      method: "POST",
      body: JSON.stringify({ name: "t3-compatibility", color: "D93F0B", description: "T3 nightly patch compatibility failures" }),
    });
  } else if (!label.ok) {
    throw new Error(`Could not check compatibility label: HTTP ${label.status}`);
  }
  const items = await api(token, repo, "/issues?state=open&labels=t3-compatibility&per_page=100");
  const issue = items.find((item) => !item.pull_request);
  const byOutput = new Map();
  for (const { profile, result } of failures) byOutput.set(result.output, [...(byOutput.get(result.output) ?? []), profile]);
  const detail = [...byOutput]
    .map(([output, profiles]) => `### ${profiles.join("; ")}\n\n\`\`\`text\n${output}\n\`\`\``)
    .join("\n\n");
  const comparison = `https://github.com/pingdotgg/t3code/releases/tag/${tag}`;
  const body = [
    `T3 nightly **${tag}** no longer matches this patch with the current \`${patchSha.slice(0, 7)}\` revision.`,
    "",
    `- [T3 release](${comparison})`,
    `- Patch revision: \`${patchSha}\``,
    "- This is a compatibility report only; no patch was applied.",
    "",
    detail,
    "",
    "To investigate, extract this release's `app.asar` and follow `AGENTS.md` section 6. Review any proposed patch manually; matching and syntax checks do not prove the UI behaves correctly.",
  ].join("\n");

  if (!issue) {
    await api(token, repo, "/issues", {
      method: "POST",
      body: JSON.stringify({
        title: `[t3-compatibility] ${tag} no longer matches`,
        body,
        labels: ["t3-compatibility"],
      }),
    });
    return;
  }
  await api(token, repo, `/issues/${issue.number}/comments`, {
    method: "POST",
    body: JSON.stringify({ body: `Compatibility failure on **${tag}** with patch \`${patchSha.slice(0, 7)}\`:\n\n${detail}` }),
  });
  // The title names the newest failing build, so the issue list shows what is broken now.
  await api(token, repo, `/issues/${issue.number}`, {
    method: "PATCH",
    body: JSON.stringify({ title: `[t3-compatibility] ${tag} no longer matches` }),
  });
}

// The open issue answers one question: does this patch revision handle the newest nightly? Older builds
// are superseded (T3 updates to the newest), so their results only go in the run summary.
export function latestVerdict(newestTag, state, patchSha) {
  const result = newestTag && state.checked[`${patchSha}:${newestTag}`];
  if (!Array.isArray(result?.failed)) return null;
  return { tag: newestTag, patch: patchSha, checkedAt: result.checkedAt, failed: result.failed };
}

export function issueAction(newestTag, state, patchSha) {
  const verdict = latestVerdict(newestTag, state, patchSha);
  return verdict && (verdict.failed.length ? "report" : "close");
}

async function closeIssues(token, repo, tag, patchSha) {
  const items = await api(token, repo, "/issues?state=open&labels=t3-compatibility&per_page=100");
  for (const issue of items.filter((item) => !item.pull_request)) {
    await api(token, repo, `/issues/${issue.number}/comments`, {
      method: "POST",
      body: JSON.stringify({ body: `The newest T3 nightly **${tag}** passes all ${PROFILES.length} option sets (dry-run and syntax check) with patch \`${patchSha.slice(0, 7)}\`, so this is closed. The next failure opens a new issue. Matching and syntax checks do not prove the UI behaves correctly.` }),
    });
    await api(token, repo, `/issues/${issue.number}`, {
      method: "PATCH",
      body: JSON.stringify({ state: "closed", state_reason: "completed" }),
    });
  }
}

function summarize(lines) {
  if (!process.env.GITHUB_STEP_SUMMARY) return;
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join("\n")}\n`);
}

async function main() {
  const statePath = process.env.T3_CHECK_STATE;
  const state = statePath && fs.existsSync(statePath)
    ? JSON.parse(fs.readFileSync(statePath, "utf8"))
    : { cursorTag: null, checked: {} };
  state.checked ??= {};
  const saveState = () => statePath && fs.writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`);

  const token = process.env.GITHUB_TOKEN;
  const repo = process.env.GITHUB_REPOSITORY;
  const patchSha = process.env.GITHUB_SHA;
  if (!token || !repo || !patchSha) throw new Error("GITHUB_TOKEN, GITHUB_REPOSITORY and GITHUB_SHA are required");

  const event = process.env.GITHUB_EVENT_NAME;
  markScheduled(state, event);
  const requestedTag = process.env.INPUT_TAG?.trim();
  const stopTag = requestedTag || (event === "schedule" ? state.cursorTag : undefined);
  const releases = await listReleases(token, "pingdotgg/t3code", stopTag);
  const selected = selectReleases(releases, state, event, requestedTag);
  if (!selected.length) {
    saveState();
    summarize(["## T3 nightly compatibility", "", "No unchecked nightlies found."]);
    return;
  }

  const script = path.resolve("t3-timeline-tweaks.mjs");
  const summary = ["## T3 nightly compatibility", "", "| Nightly | Result |", "|---|---|"];
  const failuresByTag = new Map();
  for (const release of selected) {
    const key = `${patchSha}:${release.tag_name}`;
    if (state.checked[key]) continue;

    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "t3-nightly-"));
    try {
      const asar = await downloadArchive(token, "pingdotgg/t3code", release, directory);
      const failures = PROFILES.map((env) => ({
        profile: profileLabel(env),
        result: checkProfile(script, asar, env, directory),
      })).filter(({ result }) => !result.passed);
      summary.push(
        `| ${release.tag_name} | ${failures.length ? `fail: ${failures.map((item) => item.profile).join("; ")}` : `pass (${PROFILES.length} option sets)`} |`,
      );
      state.checked[key] = {
        checkedAt: new Date().toISOString(),
        profiles: PROFILES.length,
        failed: failures.map((item) => item.profile),
      };

      if (failures.length && failures.every(({ result }) => isPatchFailure(result))) {
        failuresByTag.set(release.tag_name, failures);
      } else if (failures.length) {
        throw new Error(`${release.tag_name}: dry-run failed for a non-matcher reason:\n${failures.map((item) => item.result.output).join("\n")}`);
      }
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }

  // Only default-branch runs speak for the published patch: a dispatch on another branch (a proposed fix)
  // must not close the issue or clear desktop warnings, so its results stay in the run summary.
  if (process.env.GITHUB_REF !== DEFAULT_REF) {
    summarize([...summary, "", `Not recorded: ${process.env.GITHUB_REF} is not ${DEFAULT_REF}.`]);
    return;
  }
  const newest = releases[0]?.tag_name;
  // The re-apply job warns from this verdict on the newest nightly.
  state.latest = latestVerdict(newest, state, patchSha) ?? state.latest;
  state.cursorTag = nextCursor(state, selected, event, requestedTag);
  const entries = Object.entries(state.checked);
  state.checked = Object.fromEntries(entries.slice(-STATE_LIMIT));
  saveState();

  const action = issueAction(newest, state, patchSha);
  // A failure is reported in the run that finds it; later runs only re-check new builds.
  if (action === "report" && failuresByTag.has(newest)) await openOrUpdateIssue(token, repo, newest, patchSha, failuresByTag.get(newest));
  if (action === "close") await closeIssues(token, repo, newest, patchSha);
  summarize(summary);
}

// The user's own option set: T3_* from the environment if any is set, else from the macOS re-apply job.
export function localOptions(env, plist = "") {
  const keys = ["T3_COLLAPSE", "T3_TOOLS", "T3_THOUGHTS", "T3_QUESTIONS"];
  // A variable set to "" still counts as set, so it can clear an option the re-apply job has.
  const fromEnv = keys.some((key) => key in env);
  const own = {};
  for (const key of keys) {
    const value = fromEnv ? env[key] : plist.match(new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`))?.[1];
    if (value) own[key] = value;
  }
  return own;
}

// `--local <app.asar>`: the same checks as the workflow on one local archive, plus the user's own options.
function runLocal(asar) {
  if (!asar || !fs.existsSync(asar)) throw new Error("Usage: node scripts/check-t3-nightly.mjs --local <app.asar or backup/app.asar.<version>>");
  const plist = path.join(os.homedir(), "Library/LaunchAgents/local.t3-timeline-tweaks.plist");
  const own = localOptions(process.env, fs.existsSync(plist) ? fs.readFileSync(plist, "utf8") : "");
  const sets = PROFILES.some((env) => profileLabel(env) === profileLabel(own)) ? PROFILES : [...PROFILES, own];
  const script = fileURLToPath(new URL("../t3-timeline-tweaks.mjs", import.meta.url));
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "t3-local-"));
  let failed = 0;
  try {
    for (const env of sets) {
      const result = checkProfile(script, path.resolve(asar), env, directory);
      const label = `${profileLabel(env)}${profileLabel(env) === profileLabel(own) ? " (yours)" : ""}`;
      if (/Already patched/.test(result.output)) throw new Error(`${asar} is patched; check the original in backup/ instead.`);
      if (!result.passed) failed++;
      console.log(result.passed ? `ok    ${label}` : `FAIL  ${label}\n${result.output}`);
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
  console.log(failed ? `${failed} of ${sets.length} option sets failed.` : `All ${sets.length} option sets pass (dry-run and syntax check).`);
  if (failed) process.exitCode = 1;
}

// `--download <tag> <dir>`: fetch one T3 nightly's app.asar into <dir> (SHA-256 verified) and print its path,
// so a nightly that is not installed yet can be checked with --local and patched against with T3_APP.
async function runDownload(tag, directory) {
  if (!NIGHTLY_TAG.test(tag ?? "") || !directory) throw new Error("Usage: node scripts/check-t3-nightly.mjs --download <nightly tag> <dir>");
  fs.mkdirSync(directory, { recursive: true });
  const token = process.env.GITHUB_TOKEN;
  const release = await api(token, "pingdotgg/t3code", `/releases/tags/${tag}`);
  console.log(await downloadArchive(token, "pingdotgg/t3code", release, path.resolve(directory)));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === "--local") {
    try {
      runLocal(process.argv[3]);
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  } else if (process.argv[2] === "--download") {
    runDownload(process.argv[3], process.argv[4]).catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
  } else {
    main().catch((error) => {
      console.error(error.stack ?? error);
      if (process.env.GITHUB_STEP_SUMMARY) {
        fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## T3 nightly compatibility\n\n**Checker error:** ${error.message}\n`);
      }
      process.exitCode = 1;
    });
  }
}
