import test from "node:test";
import assert from "node:assert/strict";
import { PROFILES, isPatchFailure, issueAction, latestVerdict, localOptions, markScheduled, nightlyReleases, nextCursor, profileLabel, selectReleases } from "./check-t3-nightly.mjs";

const release = (tag_name, published_at = "2026-12-02T00:00:00Z", draft = false) => ({
  tag_name,
  published_at,
  draft,
});

test("keeps only published nightly tags and orders newest first", () => {
  const found = nightlyReleases([
    release("v0.1.14-nightly.20261201.5564", "2026-12-01T00:00:00Z"),
    release("v0.1.14", "2026-12-02T00:00:00Z"),
    release("v0.1.14-nightly.20261202.5597"),
    release("v0.1.14-nightly.20261202.5598", "2026-12-02T01:00:00Z", true),
  ]);
  assert.deepEqual(found.map(({ tag_name }) => tag_name), [
    "v0.1.14-nightly.20261202.5597",
    "v0.1.14-nightly.20261201.5564",
  ]);
});

test("schedule selects every newer release since its cursor", () => {
  const releases = [
    release("v0.1.14-nightly.20261203.5601", "2026-12-03T00:00:00Z"),
    release("v0.1.14-nightly.20261202.5597", "2026-12-02T00:00:00Z"),
    release("v0.1.14-nightly.20261201.5564", "2026-12-01T00:00:00Z"),
  ];
  assert.deepEqual(
    selectReleases(releases, { cursorTag: "v0.1.14-nightly.20261201.5564" }, "schedule").map(({ tag_name }) => tag_name),
    ["v0.1.14-nightly.20261203.5601", "v0.1.14-nightly.20261202.5597"],
  );
  assert.throws(
    () => selectReleases(releases, { cursorTag: "v0.1.14-nightly.20261001.4000" }, "schedule"),
    /refusing to skip builds/,
  );
});

test("pushes recheck the newest three builds; dispatch validates the requested tag", () => {
  const releases = Array.from({ length: 5 }, (_, i) =>
    release(`v0.1.14-nightly.2026120${5 - i}.${5600 - i}`, `2026-12-0${5 - i}T00:00:00Z`),
  );
  assert.equal(selectReleases(releases, {}, "push").length, 3);
  assert.equal(
    selectReleases(releases, {}, "workflow_dispatch", releases[3].tag_name)[0].tag_name,
    releases[3].tag_name,
  );
  assert.throws(() => selectReleases(releases, {}, "workflow_dispatch", "v0.1.14"), /Not a T3 nightly tag/);
  assert.equal(nextCursor({ cursorTag: releases[4].tag_name }, releases.slice(0, 3), "push"), releases[4].tag_name);
  assert.equal(nextCursor({}, releases.slice(0, 3), "push"), releases[0].tag_name);
  assert.equal(nextCursor({ cursorTag: releases[4].tag_name }, releases.slice(0, 3), "schedule"), releases[0].tag_name);
});

test("only scheduled runs refresh lastScheduledAt; a push starts the clock once", () => {
  const t1 = new Date("2026-12-03T00:00:00Z");
  const t2 = new Date("2026-12-03T03:00:00Z");
  assert.equal(markScheduled({}, "workflow_dispatch", t1).lastScheduledAt, undefined);
  assert.equal(markScheduled({}, "push", t1).lastScheduledAt, t1.toISOString());
  assert.equal(markScheduled({ lastScheduledAt: t1.toISOString() }, "push", t2).lastScheduledAt, t1.toISOString());
  assert.equal(markScheduled({ lastScheduledAt: t1.toISOString() }, "schedule", t2).lastScheduledAt, t2.toISOString());
});

test("option sets are distinct, start with defaults, and turn every option on somewhere", () => {
  const labels = PROFILES.map(profileLabel);
  assert.equal(labels[0], "defaults");
  assert.equal(new Set(labels).size, labels.length);
  const used = (key) => new Set(PROFILES.flatMap((env) => env[key]?.split(",") ?? []));
  for (const option of ["turns", "groups", "thinking", "rows", "ok-rows", "subagents"]) assert.ok(used("T3_COLLAPSE").has(option), option);
  for (const option of ["italic", "small", "strong-line", "plain"]) assert.ok(used("T3_THOUGHTS").has(option), option);
  for (const option of ["small", "box", "short"]) assert.ok(used("T3_TOOLS").has(option), option);
});

test("patch failures include match counts, size growth and syntax errors only", () => {
  assert.ok(isPatchFailure({ output: 'Patch "x" matched 0x, expected 1x.' }));
  assert.ok(isPatchFailure({ output: "ERROR: Patched bundle grew by 12 bytes" }));
  assert.ok(isPatchFailure({ output: "Patched bundle is not valid JavaScript:\nSyntaxError" }));
  assert.ok(!isPatchFailure({ output: "ERROR: ENOENT: no such file" }));
});

test("the issue follows the newest nightly only", () => {
  const state = {
    checked: {
      "abc:v0.1.15-nightly.20261207.5864": { failed: [] },
      "abc:v0.1.15-nightly.20261207.5851": { failed: ["defaults"] },
      "old:v0.1.15-nightly.20261207.5864": { failed: ["defaults"] },
      "abc:v0.1.15-nightly.20261206.5838": { default: "fail", user: "fail" },
    },
  };
  assert.equal(issueAction("v0.1.15-nightly.20261207.5864", state, "abc"), "close");
  assert.equal(issueAction("v0.1.15-nightly.20261207.5864", state, "old"), "report");
  assert.equal(issueAction("v0.1.15-nightly.20261208.5900", state, "abc"), null);
  assert.equal(issueAction("v0.1.15-nightly.20261206.5838", state, "abc"), null);
  assert.equal(issueAction(undefined, state, "abc"), null);
  assert.deepEqual(latestVerdict("v0.1.15-nightly.20261207.5851", state, "abc"), { tag: "v0.1.15-nightly.20261207.5851", patch: "abc", checkedAt: undefined, failed: ["defaults"] });
});

test("local options come from the environment, else from the re-apply job", () => {
  const plist = "<dict><key>T3_APP</key><string>/x/app.asar</string><key>T3_COLLAPSE</key><string>ok-rows</string><key>T3_TOOLS</key><string>small,box,short</string></dict>";
  assert.equal(profileLabel(localOptions({}, plist)), "T3_COLLAPSE=ok-rows T3_TOOLS=small,box,short");
  assert.deepEqual(localOptions({ T3_THOUGHTS: "plain" }, plist), { T3_THOUGHTS: "plain" });
  assert.deepEqual(localOptions({}, ""), {});
  assert.deepEqual(localOptions({ T3_TOOLS: "" }, plist), {});
});

test("question styling can be read from the re-apply job or overridden independently", () => {
  const plist = "<key>T3_QUESTIONS</key><string>heading-color,detail-size</string>";
  assert.deepEqual(localOptions({}, plist), { T3_QUESTIONS: "heading-color,detail-size" });
  assert.deepEqual(localOptions({ T3_QUESTIONS: "heading-size" }, plist), { T3_QUESTIONS: "heading-size" });
  assert.deepEqual(localOptions({ T3_QUESTIONS: "" }, plist), {});
});
