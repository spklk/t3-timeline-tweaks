import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { patchQuestions, patchStartPage, TURN_PATCH, TURN_TOGGLE_PATCH } from "../t3-timeline-tweaks.mjs";

const boot = `<script>
  (() => {
    const LIGHT_BACKGROUND = "white";
    // ${"The splash boots before the timeline. ".repeat(150)}
    window.splash = LIGHT_BACKGROUND;
  })();
</script>`;

function start(collapsed = [], platform = "MacIntel") {
  const capture = new Set();
  const bubble = new Set();
  const window = {
    addEventListener: (_type, fn, early) => (early ? capture : bubble).add(fn),
    removeEventListener: (_type, fn) => bubble.delete(fn),
  };
  const document = { activeElement: null };
  const { script, patched } = patchStartPage(boot, collapsed);
  assert.equal(Buffer.byteLength(patched), Buffer.byteLength(boot));
  runInNewContext(script, { window, document, navigator: { platform } });
  assert.equal(window.splash, "white");
  return {
    api: window.T3X, window, document,
    press(code, overrides = {}) {
      const event = {
        code, key: "Unrelated", altKey: true, ctrlKey: platform !== "MacIntel", metaKey: platform === "MacIntel",
        getModifierState: () => false,
        preventDefault() { this.defaultPrevented = true; },
        ...overrides,
      };
      for (const listener of [...capture]) listener(event);
      for (const listener of [...bubble]) listener(event);
      return !!event.defaultPrevented;
    },
  };
}

const failed = (entry) => entry.failed === true;
const openStates = (api) => [
  api.r({}, "run"), api.g({}, "work-group:1"), api.e({ itemType: "reasoning" }),
  api.e({}, failed), api.e({ failed: true }, failed), api.g({}, "agents:1"),
];

test("T3_COLLAPSE sets independent starting defaults; rows takes precedence over ok-rows", () => {
  const keys = ["turns", "groups", "thinking", "rows", "rows", "subagents"];
  for (const kind of new Set(keys)) {
    assert.deepEqual(openStates(start([kind]).api), keys.map((key) => key !== kind));
  }
  assert.deepEqual(openStates(start(["ok-rows"]).api), [true, true, true, false, true, true]);
  assert.deepEqual(openStates(start(["ok-rows", "rows"]).api), [true, true, true, false, false, true]);
});

test("each physical key flips its kind; Everything collapses mixed defaults, then opens all", () => {
  const { api, press } = start();
  const keys = ["KeyU", "KeyG", "KeyR", "KeyX", "KeyX", "KeyS"];
  for (const code of new Set(keys)) {
    assert.ok(press(code));
    assert.deepEqual(openStates(api), keys.map((key) => key !== code));
    assert.ok(press(code));
  }
  press("KeyU");
  press("KeyO");
  assert.deepEqual(openStates(api), keys.map(() => false));
  press("KeyO");
  assert.deepEqual(openStates(api), keys.map(() => true));
  assert.equal(api.w(), 6);
});

test("ok-rows toggles between all rows open and only failed rows open, including Everything", () => {
  const { api, press } = start(["ok-rows"], "Linux x86_64");
  press("KeyX");
  assert.deepEqual(openStates(api), [true, true, true, true, true, true]);
  press("KeyX");
  assert.deepEqual(openStates(api), [true, true, true, false, true, true]);
  press("KeyO");
  assert.deepEqual(openStates(api), [false, false, false, false, true, false]);
  press("KeyO");
  assert.deepEqual(openStates(api), [true, true, true, true, true, true]);
});

test("shortcuts work in the composer but ignore other modifiers, repeats, IME, terminal and handled keys", () => {
  const { api, press, document, window } = start();
  const terminal = { isConnected: true, closest: () => ({ dataset: { terminalOwner: "drawer" } }) };
  for (const override of [
    { altKey: false }, { ctrlKey: true }, { metaKey: false }, { shiftKey: true },
    { repeat: true }, { isComposing: true }, { keyCode: 229 }, { target: terminal },
  ]) assert.equal(press("KeyU", override), false);
  assert.equal(press("KeyP"), false);
  document.activeElement = terminal;
  assert.equal(press("KeyU"), false);
  document.activeElement = { isConnected: true, closest: () => null };
  window.addEventListener("keydown", (event) => {
    if (event.code === "KeyU") event.preventDefault();
  });
  assert.equal(press("KeyU"), true);
  assert.equal(api.v(), 0);
  assert.equal(press("KeyG", { defaultPrevented: true }), true);
  assert.equal(api.v(), 0);
  assert.equal(press("KeyG", { target: document.activeElement }), true);
  assert.equal(api.v(), 1);
});

test("clearing reaches current and remembered threads without changing other disclosures or scroll positions", () => {
  const { api, press } = start();
  const state = () => ({
    runs: { expandedRunIds: new Set(["run"]), autoExpandedRunId: "run" },
    workGroups: new Set(["work-group:1", "agents:1", "collapsed-work:1"]),
    workGroupState: { expandedEntries: new Set(["entry"]), scrollPositions: new Map([["group", 25]]) },
    attempts: new Set(["attempt"]),
  });
  const active = state();
  const remembered = state();
  const disposed = state();
  api.m = new Map([["thread", { disclosures: remembered }]]);
  let anchors = 0, notifications = 0;
  api.a(active.runs, active.workGroups, active.workGroupState, () => anchors++);
  api.a(disposed.runs, disposed.workGroups, disposed.workGroupState, () => assert.fail("disposed thread anchored"))();
  const unsubscribe = api.s(() => { assert.equal(anchors, ++notifications); });
  press("KeyG");
  for (const thread of [active, remembered]) {
    assert.deepEqual([...thread.workGroups], ["agents:1", "collapsed-work:1"]);
    assert.equal(thread.runs.expandedRunIds.size, 1);
    assert.equal(thread.workGroupState.expandedEntries.size, 1);
  }
  press("KeyS");
  press("KeyU");
  press("KeyR");
  for (const thread of [active, remembered]) {
    assert.deepEqual([...thread.workGroups], ["collapsed-work:1"]);
    assert.equal(thread.runs.expandedRunIds.size, 0);
    assert.equal(thread.runs.autoExpandedRunId, null);
    assert.equal(thread.workGroupState.expandedEntries.size, 0);
    assert.equal(thread.workGroupState.scrollPositions.get("group"), 25);
    assert.equal(thread.attempts.size, 1);
  }
  assert.equal(disposed.workGroups.size, 3);
  unsubscribe();
  press("KeyO");
  assert.equal(notifications, 4);
});

test("boot patch rejects inline scripts it cannot strip safely", () => {
  assert.throws(() => patchStartPage(boot.replace('"white"', "`old\n  new`")), /safe start page boot script/);
  assert.throws(() => patchStartPage(boot.replace('"white"', '"old\\\n  new"')), /safe start page boot script/);
  assert.throws(() => patchStartPage(boot + boot), /matched 2x, expected 1x/);
});

const questionHeading = (layout, style = "text-muted-foreground") =>
  `h.jsx(\`span\`,{className:cx(\`min-w-0 ${style}\`,${layout}),dir:bidi(q.header),children:q.header})`;
const inlineLayout = "collapsed?`max-w-1/2 truncate`:`wrap-anywhere`";
const questionBundle = (source) => `${source}\n//# sourceMappingURL=question-card.js.map\n`;

test("question heading size and color preserve the layout variable or inline conditional", () => {
  for (const layout of ["layout", inlineLayout]) {
    const source = questionBundle(questionHeading(layout));
    for (const [option, style] of [
      ["heading-size", "text-muted-foreground text-sm"],
      ["heading-color", "text-foreground"],
    ]) {
      assert.equal(patchQuestions(source, new Set([option])).trimEnd(), questionHeading(layout, style));
    }
  }
});

test("question heading rejects an unrecognized layout or two recognized headings", () => {
  const options = new Set(["heading-size"]);
  const unrelated = questionHeading("collapsed?`truncate`:`wrap-anywhere`");
  assert.throws(() => patchQuestions(questionBundle(unrelated), options), /matched 0x, expected 1x/);
  const duplicate = `${questionHeading("layout")};${questionHeading(inlineLayout)}`;
  assert.throws(() => patchQuestions(questionBundle(duplicate), options), /matched 2x, expected 1x/);
});

const turnHelpers = "var initial={expandedRunIds:new Set,autoExpandedRunId:null};" +
  "function reveal(e,t){return e.expandedRunIds.has(t)?e:{...e,expandedRunIds:new Set(e.expandedRunIds).add(t)}}" +
  "function remove(e,t){let n=new Set(e.expandedRunIds);return n.delete(t),{expandedRunIds:n,autoExpandedRunId:e.autoExpandedRunId===t?null:e.autoExpandedRunId}}";
const turnToggle = "{return e.expandedRunIds.has(t)?remove(e,t):reveal(e,t)}";
const turnInterrupt =
  "function interrupt(e,t,n){return n.runId===t.runId?t.status!==`running`||n.status!==`interrupted`||e.expandedRunIds.has(n.runId)?e:{...reveal(e,n.runId),autoExpandedRunId:n.runId}:e.autoExpandedRunId===t.runId?remove(e,t.runId):e}";

for (const [shape, turns] of [
  ["standalone", `${turnHelpers}function toggle(e,t)${turnToggle}${turnInterrupt}`],
  ["inlined", `${turnHelpers}${turnInterrupt}const toggle=(e,t)=>function(e,t)${turnToggle}(e,t);`],
]) test(`patched Find/citation reveal, ${shape} manual click and temporary interruption work for both defaults`, () => {
  let source = turns;
  for (const { re, to, count } of [TURN_PATCH, TURN_TOGGLE_PATCH]) {
    assert.equal(source.match(re)?.length, count);
    source = source.replace(re, to);
  }
  for (const openByDefault of [true, false]) {
    const { api } = start(openByDefault ? [] : ["turns"]);
    const { initial, reveal, toggle, interrupt } = runInNewContext(`${source};({initial,reveal,toggle,interrupt})`, { T3X: api });
    const id = "run";
    const isOpen = (state) => api.r(state, id);
    const open = openByDefault ? initial : toggle(initial, id);
    const closed = openByDefault ? toggle(initial, id) : initial;
    assert.equal(reveal(open, id), open);
    assert.equal(isOpen(reveal(closed, id)), true);
    assert.equal(isOpen(toggle(open, id)), false);
    assert.equal(isOpen(toggle(closed, id)), true);
    const running = { runId: id, status: "running" };
    const interrupted = { runId: id, status: "interrupted" };
    const next = { runId: "new" };
    assert.equal(interrupt(open, running, interrupted), open);
    const auto = interrupt(closed, running, interrupted);
    assert.equal(isOpen(auto), true);
    assert.equal(isOpen(interrupt(auto, interrupted, next)), false);
    const manuallyClosed = toggle(auto, id);
    assert.equal(interrupt(manuallyClosed, interrupted, next), manuallyClosed);
  }
});

test("AltGraph is ignored on Windows and Linux only; some Mac browsers report Option as AltGraph", () => {
  const altGraph = { getModifierState: () => true };
  assert.equal(start([], "Win32").press("KeyU", altGraph), false);
  assert.equal(start([], "MacIntel").press("KeyU", altGraph), true);
});

test("the script still runs when it is started through a symlink", (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "t3xt-link-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const link = path.join(directory, "linked.mjs");
  fs.symlinkSync(fileURLToPath(new URL("../t3-timeline-tweaks.mjs", import.meta.url)), link);
  const result = spawnSync(process.execPath, [link, "no-such-command"], { encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /^Usage: /);
});
