#!/usr/bin/env node
// Local patch for T3 Code: expanded, readable thinking and a visible "Working for" status.
// See README.md for the list of changes.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const IS_MAC = process.platform === "darwin";
const IS_WIN = process.platform === "win32";
const ASAR = findAsar();
const ASSETS_DIR = "apps/server/dist/client/assets";
const BACKUP_DIR = process.env.T3_BACKUP_DIR ?? path.join(HERE, "backup");
const LABEL = "local.t3-timeline-tweaks";
const PLIST = path.join(os.homedir(), "Library/LaunchAgents", `${LABEL}.plist`);
const LOG = path.join(os.homedir(), "Library/Logs/t3-timeline-tweaks.log");
const LAST_RESTART = path.join(os.homedir(), "Library/Logs/t3-timeline-tweaks.last-restart");
const LAST_ERROR = path.join(os.homedir(), "Library/Logs/t3-timeline-tweaks.last-error");
const LAST_CHECKER = path.join(os.homedir(), "Library/Logs/t3-timeline-tweaks.last-checker");
const LAST_UPCOMING = path.join(os.homedir(), "Library/Logs/t3-timeline-tweaks.last-upcoming");
const MARKER = "/*t3xt*/";
const ID = "[\\w$]+";
const QUESTION_TOGGLE = "data-pending-user-input-toggle";
const QUESTION_OPTIONS = ["heading-size", "heading-color", "detail-size", "detail-color"];
const QUESTIONS = new Set((process.env.T3_QUESTIONS ?? "").split(",").map((s) => s.trim()).filter(Boolean));

// Opt-outs: T3_COLLAPSE=turns,groups,thinking,rows,subagents keeps those starting collapsed (upstream behaviour).
// ok-rows is rows except that failed commands/tools still start open.
const COLLAPSE_OPTIONS = ["turns", "groups", "thinking", "rows", "ok-rows", "subagents"];
const COLLAPSE = new Set((process.env.T3_COLLAPSE ?? "").split(",").map((s) => s.trim()).filter(Boolean));
// Which work rows start open. The expandedEntries Set then holds the rows flipped from that default.
// T3's own "tool call failed" check (exit code, failed/declined status, error output), which the timeline
// bundle imports under a per-build name; patchText finds that name before ok-rows uses it. The anchor is the
// tool group's "last entry failed" test (since 20261207.5864 the run-fold test wraps the check in another helper).
const FAILED_FN_RE = new RegExp(`toolLifecycleStatus!==\`declined\`&&(${ID})\\(${ID}\\.entry\\)`, "g");
let failedFn = null;
const failed = (entry) => `${failedFn}(${entry})`;
const rowsOpen = (entry) => {
  const thoughts = !COLLAPSE.has("thinking");
  if (COLLAPSE.has("rows")) return `${entry}.itemType===\`reasoning\``;
  if (COLLAPSE.has("ok-rows")) return thoughts ? `${entry}.itemType===\`reasoning\`||${failed(entry)}` : failed(entry);
  return thoughts ? "!0" : `${entry}.itemType!==\`reasoning\``;
};

// Thought styling: T3_THOUGHTS=italic,small,line|strong-line (or plain), default line,small. Always muted grey.
const THOUGHT_OPTIONS = ["italic", "small", "line", "strong-line", "plain"];
const THOUGHTS = new Set((process.env.T3_THOUGHTS || "line,small").split(",").map((s) => s.trim()).filter(Boolean));
const thoughtLine = THOUGHTS.has("strong-line") ? "border-muted-foreground/40" : THOUGHTS.has("line") ? "border-border" : null;
// Tool row styling, T3_TOOLS (comma list): small = row titles and tool-group headers smaller than replies,
// box = expanded tool details in a bordered box, short = command titles without a leading "cd <dir> &&" (or ;)
// and file titles with the home directory shown as ~.
const TOOL_OPTIONS = ["small", "box", "short"];
// In the patched code: turns "/Users/<name>" or "/home/<name>" at the start of a path into "~".
const TILDE = String.raw`.replace(/^\/(Users|home)\/[^/]+/,"~")`;
const TOOLS = new Set((process.env.T3_TOOLS ?? "").split(",").map((s) => s.trim()).filter(Boolean));

// Each patch must match exactly `count` times, otherwise nothing is written. `skip` patches are left out.
const PATCHES = [
  {
    name: "work groups start expanded (Set now tracks collapsed groups)",
    skip: COLLAPSE.has("groups"),
    // The same Set also holds the subagent lists (`agents:<run>`); the subagent patch below handles those.
    re: new RegExp(`(?<!\`agents:\\$\\{${ID}\\}\`,${ID}=)(${ID})\\.expandedWorkGroupIds\\?\\.has\\((${ID})\\)\\?\\?!1`, "g"),
    to: (_, state, id) => `!${state}.expandedWorkGroupIds?.has(${id})`,
    count: 4,
  },
  {
    name: "finished turns start expanded (Set now tracks collapsed turns)",
    skip: COLLAPSE.has("turns"),
    re: new RegExp(`if\\(!(${ID}\\.expandedRunIds\\?\\.has\\(${ID}\\.runId\\)\\)\\{)`, "g"),
    to: (_, rest) => `if(${rest}`,
    count: 1,
  },
  {
    name: "'Worked for …' header shows expanded turns as open, so one click collapses them",
    skip: COLLAPSE.has("turns"),
    // Inverts the shared fold state, which also feeds historyEndOrdinal (where the history gap goes).
    re: new RegExp(`(let ${ID}=)(${ID}\\.expandedRunIds\\?\\.has\\(${ID}\\.runId\\))\\?\\?!1,`, "g"),
    to: (_, head, has) => `${head}!${has},`,
    count: 1,
  },
  {
    name: "thought and tool rows start expanded (Set now tracks rows flipped from the default)",
    skip: COLLAPSE.has("thinking") && COLLAPSE.has("rows"),
    // The lazy initializer reads the row's Set inline or, as of 20261226.6805, in a helper after the row toggle.
    re: new RegExp(
      `(${ID}\\?\\.state\\.expandedEntries\\?\\?${ID}\\.workGroupViewState\\.expandedEntries,${ID};[^;]*?\\(\\)=>)(${ID})\\.has\\((${ID})\\.id\\)|` +
        `(\\.onToggleWorkEntry\\(${ID}\\),[^{};]{0,180}\\}\\}function ${ID}\\((${ID}),(${ID})\\)\\{return\\(\\)=>)\\5\\.has\\(\\6\\.id\\)(?=\\})`,
      "g",
    ),
    to: (_, inline, set, entry, hoisted, helperSet, helperEntry) => {
      set ??= helperSet;
      entry ??= helperEntry;
      return `${inline ?? hoisted}${set}.has(${entry}.id)!==(${rowsOpen(entry)})`;
    },
    count: 1,
  },
  {
    name: "row toggle records flips from the default, so a manual collapse survives remounts",
    skip: COLLAPSE.has("thinking") && COLLAPSE.has("rows"),
    // Anchors on the toggle callback call before the flip: onToggleEntry?.() or, since 20261207.5864,
    // ...:a!==void 0&&o.onToggleWorkEntry(a).
    re: new RegExp(
      `(onToggle(?:Entry\\?\\.\\(\\)|WorkEntry\\(${ID}\\)),)(${ID})\\?(${ID})\\.add\\((${ID})\\.id\\):\\3\\.delete\\(\\4\\.id\\)`,
      "g",
    ),
    to: (m, head, open, _set, entry) => `${head}${open}!==(${rowsOpen(entry)})${m.slice(head.length + open.length)}`,
    count: 1,
  },
  {
    name: "subagent lists show every agent instead of the first 3 (Set now tracks collapsed lists)",
    skip: COLLAPSE.has("subagents"),
    // By 20261214.6214 a run lists its first 3 subagents with an "N more" toggle kept in the work-group
    // Set under `agents:<run>`; the toggle itself is the shared work-group toggle, so only the read flips.
    re: new RegExp(`(=\`agents:\\$\\{${ID}\\}\`,${ID}=)(${ID})\\.expandedWorkGroupIds\\?\\.has\\((${ID})\\)\\?\\?!1`, "g"),
    to: (_, head, state, id) => `${head}!${state}.expandedWorkGroupIds?.has(${id})`,
    count: 1,
  },
  {
    name: "reasoning text is muted, reply-sized unless T3_THOUGHTS has small, italic if it has italic",
    // Anchored on the reasoning component's own type check, so a look-alike component elsewhere cannot match.
    // The text is entry.detail??`` or, since 20261207.5864, a local holding the (lazily loaded) reasoning text.
    re: new RegExp(`(type===\`reasoning\`[^]{0,1200}?className:\`)text-foreground(\`,text:${ID}(?:\\.detail\\?\\?\`\`)?,)`, "g"),
    to: (_, head, tail) =>
      `${head}text-secondary-label${THOUGHTS.has("italic") ? " italic" : ""} ${THOUGHTS.has("small") ? "text-xs" : "text-sm"}${tail}`,
    count: 1,
  },
  {
    name: "'Working for …' row is not inserted under the user message",
    re: new RegExp(`${ID}\\.isWorking&&${ID}===${ID}&&${ID}\\(\\),`, "g"),
    to: () => "",
    count: 1,
  },
  {
    name: "'Working for …' row goes at the bottom of the timeline while working",
    re: new RegExp(`&&!(${ID})&&${ID}===${ID}\\.length&&(${ID})\\(\\)`, "g"),
    to: (_, hasRow, push) => `&&!${hasRow}&&${push}()`,
    count: 1,
  },
  {
    name: "'Working for …' row also goes below the live 'Thinking' row and its open tool group",
    re: new RegExp(
      `if\\((${ID}\\.isWorking&&!${ID}&&${ID}\\(\\)),(${ID}\\.isWorking&&${ID}\\.latestRun\\?\\.turnEnded!==!0[^]{0,800}?else\\{[^{}]{0,120}?${ID}\\.push\\(\\{kind:\`thinking\`,id:${ID},createdAt:${ID}\\.activeTurnStartedAt\\?\\?null(?:,\\.\\.\\.[^;]{0,60}?)?\\}\\)\\}\\})`,
      "g",
    ),
    to: (_, push, thinking) => `if(${thinking}${push};`,
    count: 1,
  },
  {
    name: "'Working for …' row: top divider (it sits at the bottom) and small italic thinking-colored status text",
    // By 20261214.6214 the text classes are joined at render time (the row can hold a subagent toggle,
    // a button shared with the "Worked for …" header, so its own text stays as is) and the divider follows them.
    // Since 20261221.6587 the divider also has `select-none`, which stays as is.
    re: new RegExp(
      `(\\(\`flex min-w-0 gap-2 )text-sm leading-relaxed text-muted-foreground( tabular-nums\`,${ID}\\)[^]{0,900}?className:\`)border-b border-border\\/60 pb-2 pt-1((?: select-none)?\`)`,
      "g",
    ),
    to: (_, head, mid, tail) => `${head}text-xs italic leading-relaxed text-secondary-label${mid}border-t border-border/60 pb-1 pt-2${tail}`,
    count: 1,
  },
  {
    name: "'Working for …' row always shimmers (upstream only does it while compacting/preparing)",
    re: new RegExp(
      `(\\{isCompacting:${ID},isPreparingWorktree:${ID},backgroundWorktreeSetup:${ID}\\}=\\(0,${ID}\\.use\\)\\(${ID}\\),(?:${ID}=[^,]*,)?(${ID}))=${ID}\\|\\|${ID},`,
      "g",
    ),
    to: (_, head) => `${head}=!0,`,
    count: 1,
  },
  {
    name: "'Working for …' shimmer matches the brain icon: muted icon-grey text under the white overlay band",
    re: new RegExp(
      `(\`Working\\.\\.\\.\`[^]{0,700}?className:\`relative shrink-0 overflow-hidden whitespace-nowrap)\``,
      "g",
    ),
    to: (_, head) => `${head} text-icon-muted\``,
    count: 1,
  },
  {
    name: "tool/command row titles are smaller than replies (T3_TOOLS small)",
    skip: !TOOLS.has("small"),
    re: /className:`flex min-w-0 w-full items-baseline gap-1\.5 text-sm leading-relaxed`/g,
    to: (m) => m.replace("text-sm", "text-xs"),
    count: 1,
  },
  {
    name: "tool-group headers are smaller than replies (T3_TOOLS small)",
    skip: !TOOLS.has("small"),
    re: /className:`relative min-h-6 w-fit max-w-full min-w-0 overflow-hidden rounded-md text-sm leading-relaxed`/g,
    to: (m) => m.replace("text-sm", "text-xs"),
    count: 1,
  },
  {
    name: "expanded tool details (command, arguments, output) sit in a bordered box (T3_TOOLS box)",
    skip: !TOOLS.has("box"),
    re: new RegExp(`(=${ID}\\(\`space-y-1\\.5)(\`,${ID}\\))`, "g"),
    to: (_, head, tail) => `${head} rounded-md border p-2${tail}`,
    count: 1,
  },
  {
    name: "command titles drop a leading 'cd <dir> &&' or 'cd <dir>;', quoted dirs too (T3_TOOLS short)",
    skip: !TOOLS.has("short"),
    re: new RegExp(`(if\\((${ID})\\.command\\?\\.trim\\(\\)\\)return ${ID}\\(\\2\\.command\\))`, "g"),
    to: (_, head) => `${head}.replace(/^cd ("[^"]*"|'[^']*'|\\S+?) ?(&&|;) /,\`\`)`,
    count: 1,
  },
  {
    name: "changed-file titles show the home directory as ~ (T3_TOOLS short)",
    skip: !TOOLS.has("short"),
    // Since 20261217.6347 the single-file branch tries a formatter with the same path before falling back to it.
    re: new RegExp(
      `(let (${ID})=${ID}\\(${ID},${ID}\\))(;return (${ID})\\.changedFiles\\.length===1\\?(?:${ID}\\(\\4,${ID},\\2\\)\\?\\?)?\\2:)`,
      "g",
    ),
    to: (_, head, _r, tail) => `${head}${TILDE}${tail}`,
    count: 1,
  },
  {
    name: "'Read file' titles show the home directory as ~ (T3_TOOLS short)",
    skip: !TOOLS.has("short"),
    re: new RegExp(`(===\`read\`&&(${ID})\\[0\\]\\)return ${ID}\\(\\2\\[0\\])`, "g"),
    to: (_, head) => `${head}${TILDE}`,
    count: 1,
  },
  {
    name: "approval prompt shows the whole command instead of scrolling it past 10rem; no longer a scroll tab stop (frees space too)",
    // The cap and tab stop sit on the shared <code> of every detail part; without the cap the
    // "Scroll to read all of it" hints stay hidden, since they test scrollHeight > clientHeight.
    re: new RegExp(
      "block max-h-40 min-w-0 overflow-auto (whitespace-pre-wrap font-mono text-xs leading-5 text-foreground select-text! wrap-anywhere) \\[scrollbar-width:thin\\] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring\\/70`" +
        `([\\s\\S]{0,400}?"data-approval-detail":${ID}),tabIndex:0`,
      "g",
    ),
    to: (_, classes, between) => `block min-w-0 ${classes}\`${between}`,
    count: 1,
  },
  {
    name: "tool-call group grows with its content instead of scrolling past min(18rem, 50dvh)",
    // By 20261214.6214 the "fits" check sets a CSS variable (the `var(...)` term) instead of React state,
    // so the uncapped height can no longer loop renders (React error #185) and needs no patch of its own.
    // Builds before that need one, so this matches only the CSS-variable form.
    re: new RegExp(`(let ${ID}=)\`calc\\(min\\(18rem, 50dvh\\) \\+ \\$\\{${ID}\\}px \\+ var\\(\\$\\{${ID}\\}, 0px\\)\\)\``, "g"),
    to: (_, head) => `${head}\`none\``,
    count: 1,
  },
  {
    name: "reasoning panel has no max-height cap, never scrolls itself, and has a rule down its left edge (T3_THOUGHTS line)",
    re: /ms-7 flex max-h-96 flex-col gap-3 overflow-auto px-0\.5 /g,
    to: () => (thoughtLine ? `ms-3 flex flex-col gap-3 border-s-2 ${thoughtLine} ps-3 ` : "ms-7 flex flex-col gap-3 px-0.5 "),
    count: 1,
  },
  {
    name: "strip sourceMappingURL comment to free space for the style patches",
    re: /\n\/\/# sourceMappingURL=[\w.-]+\.js\.map/g,
    to: () => "",
    count: 1,
  },
];

const log = (msg) => console.log(`${new Date().toISOString()} ${msg}`);

const unknownQuestions = [...QUESTIONS].filter((option) => !QUESTION_OPTIONS.includes(option));
if (unknownQuestions.length) {
  log(`ERROR: T3_QUESTIONS has unknown ${unknownQuestions.join(", ")}; use ${QUESTION_OPTIONS.join(", ")}.`);
  process.exit(1);
}
const unknownCollapse = [...COLLAPSE].filter((c) => !COLLAPSE_OPTIONS.includes(c));
if (unknownCollapse.length) {
  log(`ERROR: T3_COLLAPSE has unknown ${unknownCollapse.join(", ")}; use ${COLLAPSE_OPTIONS.join(", ")}.`);
  process.exit(1);
}
const unknownTools = [...TOOLS].filter((c) => !TOOL_OPTIONS.includes(c));
if (unknownTools.length) {
  log(`ERROR: T3_TOOLS has unknown ${unknownTools.join(", ")}; use ${TOOL_OPTIONS.join(", ")}.`);
  process.exit(1);
}
const unknownThoughts = [...THOUGHTS].filter((c) => !THOUGHT_OPTIONS.includes(c));
if (unknownThoughts.length) {
  log(`ERROR: T3_THOUGHTS has unknown ${unknownThoughts.join(", ")}; use ${THOUGHT_OPTIONS.join(", ")}.`);
  process.exit(1);
}

// T3_APP may point at the app (bundle or install dir) or directly at app.asar.
function asarIn(appPath) {
  if (appPath.endsWith(".asar")) return appPath;
  return path.join(appPath, IS_MAC ? "Contents/Resources/app.asar" : "resources/app.asar");
}

function installRoots() {
  if (IS_MAC) return ["/Applications", path.join(os.homedir(), "Applications")];
  if (IS_WIN) {
    return [
      process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "Programs"),
      process.env.ProgramFiles,
    ].filter(Boolean);
  }
  return ["/opt", path.join(os.homedir(), "Applications"), path.join(os.homedir(), ".local/opt")];
}

function findAsar() {
  // An explicit T3_APP may name the archive file itself, such as a backup (app.asar.<version>) to dry-run.
  const explicit = process.env.T3_APP;
  if (explicit) return fs.statSync(explicit, { throwIfNoEntry: false })?.isFile() ? explicit : asarIn(explicit);
  const found = [];
  for (const root of installRoots()) {
    let names;
    try {
      names = fs.readdirSync(root);
    } catch {
      continue;
    }
    for (const name of names) {
      if (!/t3[ -]?code/i.test(name)) continue;
      const asar = asarIn(path.join(root, name));
      if (fs.existsSync(asar)) found.push(asar);
    }
  }
  found.sort((a, b) => Number(/nightly/i.test(b)) - Number(/nightly/i.test(a)));
  return found[0] ?? asarIn(path.join(installRoots()[0] ?? ".", IS_MAC ? "T3 Code.app" : "T3 Code"));
}

function appVersion() {
  const fd = fs.openSync(ASAR, "r");
  try {
    const { header, dataStart } = readHeader(fd);
    const node = header.files["package.json"];
    const buf = Buffer.alloc(node.size);
    fs.readSync(fd, buf, 0, node.size, dataStart + Number(node.offset));
    return JSON.parse(buf.toString("utf8")).version;
  } finally {
    fs.closeSync(fd);
  }
}

function readHeader(fd) {
  const sizeBuf = Buffer.alloc(8);
  fs.readSync(fd, sizeBuf, 0, 8, 0);
  const headerPickleSize = sizeBuf.readUInt32LE(4);
  const headerBuf = Buffer.alloc(headerPickleSize);
  fs.readSync(fd, headerBuf, 0, headerPickleSize, 8);
  const jsonLen = headerBuf.readUInt32LE(4);
  const json = headerBuf.subarray(8, 8 + jsonLen).toString("utf8");
  const header = JSON.parse(json);
  if (JSON.stringify(header) !== json) throw new Error("Unexpected asar header encoding");
  return { header, jsonLen, dataStart: 8 + headerPickleSize };
}

function readArchive(file, includeQuestions = false) {
  const fd = fs.openSync(file, "r");
  try {
    const { header, jsonLen, dataStart } = readHeader(fd);

    let dir = header;
    for (const part of ASSETS_DIR.split("/")) {
      dir = dir.files?.[part];
      if (!dir) throw new Error(`${ASSETS_DIR} not found in app.asar`);
    }
    const names = Object.keys(dir.files).filter((n) => n.endsWith(".js"));
    names.sort((a, b) => Number(b.startsWith("_chat-")) - Number(a.startsWith("_chat-")));
    let timeline;
    let questions;
    for (const name of names) {
      const node = dir.files[name];
      if (node.unpacked || node.size === undefined) continue;
      const content = Buffer.alloc(node.size);
      fs.readSync(fd, content, 0, node.size, dataStart + Number(node.offset));
      const text = content.toString("utf8");
      const asset = { node, name, text };
      if (!timeline && (text.includes("expandedWorkGroupIds") || text.includes(MARKER))) timeline = asset;
      if (includeQuestions && text.includes(`"${QUESTION_TOGGLE}":`)) {
        if (questions) throw new Error('Patch "question card bundle" matched more than 1x, expected 1x');
        questions = asset;
      }
      if (timeline && !includeQuestions) break;
    }
    if (!timeline) throw new Error("Timeline bundle not found in app.asar");
    if (includeQuestions && !questions) throw new Error('Patch "question card bundle" matched 0x, expected 1x');
    return { header, jsonLen, dataStart, ...timeline, questions };
  } finally {
    fs.closeSync(fd);
  }
}

function patchText(text) {
  let out = text;
  // Every mismatch is collected, so one dry-run lists all the patches a new T3 build breaks.
  const misses = [];
  if (COLLAPSE.has("ok-rows") && !COLLAPSE.has("rows")) {
    const found = [...text.matchAll(FAILED_FN_RE)];
    if (found.length === 1) failedFn = found[0][1];
    else misses.push(`T3's failed-tool check (for ok-rows) matched ${found.length}x, expected 1x`);
  }
  for (const p of PATCHES.filter((p) => !p.skip)) {
    if (typeof p.to !== "function") throw new Error(`Patch "${p.name}" has no replacement function.`);
    const hits = out.match(p.re)?.length ?? 0;
    if (hits === p.count) out = out.replace(p.re, p.to);
    else misses.push(`Patch "${p.name}" matched ${hits}x, expected ${p.count}x`);
  }
  if (misses.length) {
    throw new Error(
      `T3 changed and this copy doesn't handle it. Update: git -C "${HERE}" pull, then run apply again ` +
        `(no fix yet? see AGENTS.md section 6). ${misses.length} mismatch${misses.length > 1 ? "es" : ""}: ${misses.join("; ")}.`,
    );
  }
  return padBundle(text, out);
}

function padBundle(text, out, marker = MARKER) {
  const original = Buffer.byteLength(text);
  const patched = Buffer.byteLength(out) + Buffer.byteLength(marker);
  if (patched > original) throw new Error(`Patched bundle grew by ${patched - original} bytes`);
  return out + marker + " ".repeat(original - patched);
}

function patchQuestions(text) {
  let out = text;
  const rules = [
    {
      name: "question heading",
      enabled: QUESTIONS.has("heading-size") || QUESTIONS.has("heading-color"),
      re: new RegExp(`(\\(\`min-w-0 )text-muted-foreground(\`,${ID}\\)[^]{0,240}?\\.header)`, "g"),
      classes: `${QUESTIONS.has("heading-color") ? "text-foreground" : "text-muted-foreground"}${QUESTIONS.has("heading-size") ? " text-sm" : ""}`,
    },
    {
      name: "question detail",
      enabled: QUESTIONS.has("detail-size") || QUESTIONS.has("detail-color"),
      re: new RegExp(`(\\b${ID}\\.question,${ID};[^]{0,100}?\\(\`pt-0\\.5 )text-foreground/85(\`,${ID}\\))`, "g"),
      classes: `${QUESTIONS.has("detail-color") ? "text-secondary-label" : "text-foreground/85"}${QUESTIONS.has("detail-size") ? " text-xs" : ""}`,
    },
  ];
  for (const { name, enabled, re, classes } of rules) {
    if (!enabled) continue;
    const hits = out.match(re)?.length ?? 0;
    if (hits !== 1) throw new Error(`Patch "${name}" matched ${hits}x, expected 1x`);
    out = out.replace(re, (_, head, tail) => `${head}${classes}${tail}`);
  }
  // Offsets in the original source map no longer describe the modified bundle.
  out = out.replace(/\n\/\/# sourceMappingURL=[^\n]+\n?$/, "\n");
  return padBundle(text, out, "");
}

function patchArchive(archive) {
  const { questions } = archive;
  if (questions?.name === archive.name) {
    throw new Error('Patch "question card bundle" matched 0x as a separate asset, expected 1x');
  }
  const assets = [{ ...archive, patched: patchText(archive.text) }];
  if (questions) assets.push({ ...questions, patched: patchQuestions(questions.text) });
  return assets;
}

function integrityFor(buf, blockSize) {
  const sha = (b) => createHash("sha256").update(b).digest("hex");
  const blocks = [];
  for (let i = 0; i < buf.length; i += blockSize) blocks.push(sha(buf.subarray(i, i + blockSize)));
  return { hash: sha(buf), blocks };
}

// True when the notification was shown.
function notify(message) {
  if (!IS_MAC) return false;
  try {
    execFileSync("osascript", ["-e", `display notification ${JSON.stringify(message)} with title "T3 timeline tweaks"`]);
    return true;
  } catch {
    return false;
  }
}

// Optional T3_FIX_WEBHOOK: a URL the re-apply job POSTs to whenever it notifies that a T3 build breaks the
// patch, so a fix session (e.g. a webhook-triggered T3 scheduled task) can start at once. JSON body:
// { source, kind: "upcoming" | "failed", tag, installed, message }. The URL goes to curl on stdin, never argv.
// True when the request succeeded.
function callFixWebhook(kind, tag, message) {
  const url = process.env.T3_FIX_WEBHOOK;
  if (!url) return false;
  let installed = "unknown";
  try {
    installed = appVersion();
  } catch {}
  const body = JSON.stringify({ source: "t3-timeline-tweaks", kind, tag, installed, message });
  try {
    execFileSync("curl", ["-fsS", "--max-time", "30", "-K", "-", "-H", "content-type: application/json", "--data-binary", body], {
      input: `url = ${JSON.stringify(url)}\n`,
      stdio: ["pipe", "ignore", "pipe"],
    });
    log(`Fix webhook called (${kind} ${tag}).`);
    return true;
  } catch (error) {
    log(`WARNING: Fix webhook failed: ${error.stderr?.toString().trim() || error.message}`);
    return false;
  }
}

// apply and restore write to the archive; a backup is only ever read (dry-run, status).
function refuseBackupTarget() {
  const inside = path.relative(path.resolve(BACKUP_DIR), path.resolve(ASAR));
  if (!inside.startsWith("..") && !path.isAbsolute(inside)) {
    throw new Error(`T3_APP points into the backup directory (${ASAR}); only dry-run and status may read a backup.`);
  }
}

function apply({ quiet }) {
  if (!fs.existsSync(ASAR)) throw new Error(`Not found: ${ASAR}`);
  refuseBackupTarget();
  const version = appVersion();
  let archive = readArchive(ASAR);
  if (archive.text.includes(MARKER)) {
    if (!quiet) log(`Already patched (${version}).`);
    return;
  }
  let assets;
  try {
    if (QUESTIONS.size) archive = readArchive(ASAR, true);
    assets = patchArchive(archive);
  } catch (error) {
    if (!quiet || process.env.T3_PULLED) throw error;
    const pulled = pullFix();
    if (pulled === "updated") {
      // The fix changes PATCHES, which this process already loaded, so run the pulled script instead.
      try {
        execFileSync(process.execPath, [fileURLToPath(import.meta.url), "apply", "--quiet"], {
          stdio: "inherit",
          env: { ...process.env, T3_PULLED: "1" },
        });
      } catch (child) {
        process.exit(child.status ?? 1);
      }
      return;
    }
    if (pulled === "current") error.message = `No fix published yet for T3 ${version}; it will retry automatically. ${error.message}`;
    throw error;
  }
  // The update may have changed app.asar again while waiting, so start over from the file on disk.
  if (quiet && IS_MAC && waitForLaunch()) return apply({ quiet });

  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  for (const f of fs.readdirSync(BACKUP_DIR)) fs.rmSync(path.join(BACKUP_DIR, f));
  fs.copyFileSync(ASAR, path.join(BACKUP_DIR, `app.asar.${version}`), fs.constants.COPYFILE_FICLONE);

  for (const { node, patched } of assets) {
    if (node.integrity) Object.assign(node.integrity, integrityFor(Buffer.from(patched), node.integrity.blockSize));
  }
  const json = Buffer.from(JSON.stringify(archive.header), "utf8");
  if (json.length !== archive.jsonLen) throw new Error("Header size changed; aborting");

  const tmp = `${ASAR}.t3xt-tmp`;
  fs.copyFileSync(ASAR, tmp, fs.constants.COPYFILE_FICLONE);
  const fd = fs.openSync(tmp, "r+");
  try {
    fs.writeSync(fd, json, 0, json.length, 16);
    for (const { node, patched } of assets) {
      const bytes = Buffer.from(patched);
      fs.writeSync(fd, bytes, 0, bytes.length, archive.dataStart + Number(node.offset));
    }
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  const check = readArchive(tmp, QUESTIONS.size > 0);
  if (check.text !== assets[0].patched || check.questions?.text !== assets[1]?.patched) {
    fs.rmSync(tmp);
    throw new Error("Verification of patched archive failed");
  }
  fs.renameSync(tmp, ASAR);
  fs.rmSync(LAST_ERROR, { force: true });
  log(`Patched ${version} (${assets.map(({ name }) => name).join(", ")}). Restart T3 Code to apply.`);
  if (quiet) restartAfterPatch(version);
}

// Fast-forwards this clone to its upstream: "updated", "current", or "failed" (offline, local edits in
// the way, diverged history). Never merges or overwrites. Skipped as root, which would leave root-owned files.
const git = (...args) =>
  execFileSync("git", ["-C", HERE, ...args], {
    encoding: "utf8",
    timeout: 60_000,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  }).trim();

function pullFix() {
  if (process.getuid?.() === 0) return "failed";
  try {
    const before = git("rev-parse", "HEAD");
    git("pull", "--ff-only", "--quiet");
    const after = git("rev-parse", "HEAD");
    if (after === before) return "current";
    log(`Pulled ${before.slice(0, 7)}..${after.slice(0, 7)}; applying again.`);
    return "updated";
  } catch (error) {
    log(`Auto-pull failed: ${(error.stderr || error.message).trim().split("\n")[0]}`);
    return "failed";
  }
}

// A nightly checker (GitHub workflow) may record its results on this clone's t3-nightly-state branch.
// Every 3 h at most, read them: warn about a newer T3 nightly that breaks the patch, and warn once when
// the last scheduled run is over 24 h old (GitHub can stop a schedule silently; it also drops most cron
// slots, so gaps of 8-11 h are normal). Clones without that branch skip this.
function checkNightlyChecker() {
  if (!IS_MAC || process.getuid?.() === 0) return;
  let warned = "";
  try {
    if (Date.now() - fs.statSync(LAST_CHECKER).mtimeMs < 3 * 3600_000) return;
    warned = fs.readFileSync(LAST_CHECKER, "utf8");
  } catch {}
  fs.writeFileSync(LAST_CHECKER, warned);
  let state;
  try {
    git("fetch", "--quiet", "origin", "+refs/heads/t3-nightly-state:refs/remotes/origin/t3-nightly-state");
    state = JSON.parse(git("show", "origin/t3-nightly-state:.t3-nightly-state.json"));
  } catch {
    return;
  }
  warnUpcoming(state);
  const last = state.lastScheduledAt;
  const hours = (Date.now() - Date.parse(last)) / 3600_000;
  if (!last || !(hours > 24) || warned === last) return;
  const message = `The nightly checker last ran on schedule ${Math.round(hours)} h ago; new T3 builds go unchecked. Disable and re-enable its GitHub workflow.`;
  log(`WARNING: ${message}`);
  if (notify(message)) fs.writeFileSync(LAST_CHECKER, last);
}

// The patch failing on the installed T3 is reported only after T3 has updated. This warns earlier, from the
// checker's verdict on the newest nightly (`latest`, written by default-branch runs): when that nightly is
// newer than the installed one and fails, at most daily until a nightly passes again.
function warnUpcoming(state) {
  const latest = state.latest;
  if (!Array.isArray(latest?.failed)) return;
  if (!latest.failed.length) return fs.rmSync(LAST_UPCOMING, { force: true });
  // Nightly build number; stable versions have none, so they never compare as older.
  const build = (version) => Number(/-nightly\.\d{8}\.(\d+)$/.exec(version ?? "")?.[1]);
  let installed;
  try {
    installed = appVersion();
  } catch {
    return;
  }
  if (!(build(latest.tag) > build(installed))) return;
  try {
    if (Date.now() - fs.statSync(LAST_UPCOMING).mtimeMs < 24 * 3600_000) return;
  } catch {}
  // This runs before apply: an unpatched T3 (just updated, restored) gets apply's own error instead.
  try {
    if (!readArchive(ASAR).text.includes(MARKER)) return;
  } catch {
    return;
  }
  const version = latest.tag.replace(/^v/, "");
  const message = `T3 ${version} is out and breaks the patch (${latest.failed.length} option sets fail in the nightly checker); your T3 is still patched. Fix it before T3 updates: AGENTS.md section 6.`;
  log(`WARNING: ${message}`);
  const called = callFixWebhook("upcoming", latest.tag, message);
  if (notify(called ? `${message} A fix session was requested.` : message) || called) fs.writeFileSync(LAST_UPCOMING, latest.tag);
}

// True when this error for this T3 version was already notified; otherwise records it.
function alreadyNotified(message) {
  let version = "unknown";
  try {
    version = appVersion();
  } catch {}
  const key = `${version}\n${message}`;
  try {
    if (fs.readFileSync(LAST_ERROR, "utf8") === key) return true;
  } catch {}
  try {
    fs.writeFileSync(LAST_ERROR, key);
  } catch {}
  return false;
}

const appBundle = () => ASAR.slice(0, ASAR.indexOf(".app/") + 4);
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// Number of processes running T3's main executable: the app, then its server once the app has started.
// pgrep -a, because T3 can be an ancestor of this process (a manual run from a T3 terminal).
function t3ProcessCount(bundle) {
  const pattern = `^${bundle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/Contents/MacOS/`;
  try {
    return execFileSync("pgrep", ["-af", pattern], { encoding: "utf8" }).trim().split("\n").length;
  } catch {
    return 0; // pgrep exits 1 when nothing matches
  }
}

// macOS checks a new version's signature on its first launch, and a patched app.asar fails that check
// ("T3 Code is damaged"); later launches are not checked again. So patch only once T3 has started: its
// server process shows the app got past that check. Returns whether it had to wait.
function waitForLaunch() {
  const bundle = appBundle();
  let waited = false;
  let firstSeen = 0;
  for (;;) {
    const count = t3ProcessCount(bundle);
    if (count >= 2) return waited;
    firstSeen = count ? firstSeen || Date.now() : 0;
    if (firstSeen && Date.now() - firstSeen > 60_000) return waited; // no server after a minute; patch anyway
    if (!waited) log("Waiting for T3 Code to start before patching (macOS checks a new version on its first launch).");
    waited = true;
    // An update relaunches T3 right away, so poll fast for 10 minutes after app.asar changed, then slower.
    sleep(Date.now() - fs.statSync(ASAR).mtimeMs < 600_000 ? 250 : 2000);
  }
}

function restartAfterPatch(version) {
  const later = () => notify(`Patched T3 Code ${version}. Restart T3 Code to see the changes.`);
  const bundle = appBundle();
  const uptime = IS_MAC ? t3Uptime(bundle) : null;
  if (uptime === null) return later();
  // After an update T3 relaunches before the patch lands, so a T3 that fresh is restarted silently.
  // An older one may be running agent sessions (a fix landing hours later), so ask first.
  // A second restart within a minute (an update relaunched T3 right after ours) also asks, so a
  // T3 that keeps unpatching itself cannot loop, yet a running unpatched T3 is never left unnoticed.
  const lastRestart = fs.existsSync(LAST_RESTART) ? fs.statSync(LAST_RESTART).mtimeMs : 0;
  const restartedRecently = Date.now() - lastRestart < 60_000;
  if (restartedRecently) log("T3 Code was restarted less than a minute ago; asking before restarting again.");
  if ((restartedRecently || uptime > 120) && !askRestart(version)) return;
  fs.writeFileSync(LAST_RESTART, "");
  if (restartT3(bundle)) return log("Restarted T3 Code to load the patch.");
  later();
}

// Seconds the T3 app (and its server, same executable) has been running, or null when it is not running.
function t3Uptime(bundle) {
  const ps = execFileSync("ps", ["-axo", "etime=,command="], { encoding: "utf8" });
  const ages = ps
    .split("\n")
    .map((line) => line.trim().match(/^(?:(\d+)-)?([\d:]+)\s+(.*)$/))
    .filter((m) => m?.[3].startsWith(`${bundle}/Contents/MacOS/`))
    .map(([, days = 0, clock]) => Number(days) * 86400 + clock.split(":").reduce((t, n) => t * 60 + Number(n), 0));
  return ages.length ? Math.max(...ages) : null;
}

// Defaults to Later and gives up after 10 minutes, so an unseen dialog never stops a session or the job.
function askRestart(version) {
  const text = `T3 Code ${version} was patched. Restart it now to load the changes? Running sessions will be stopped.`;
  const script = `display dialog ${JSON.stringify(text)} with title "T3 timeline tweaks" buttons {"Later", "Restart now"} default button "Later" giving up after 600`;
  try {
    return execFileSync("osascript", ["-e", script], { encoding: "utf8" }).includes("button returned:Restart now");
  } catch {
    return false;
  }
}

function restartT3(bundle) {
  try {
    execFileSync("osascript", ["-e", `tell application ${JSON.stringify(path.basename(bundle, ".app"))} to quit`]);
  } catch {
    return false; // e.g. Automation permission denied; fall back to the notification
  }
  for (let i = 0; i < 40 && t3Uptime(bundle) !== null; i++) execFileSync("sleep", ["0.5"]);
  if (t3Uptime(bundle) !== null) return false;
  execFileSync("open", [bundle]);
  return true;
}

function restore() {
  refuseBackupTarget();
  const version = appVersion();
  const backup = path.join(BACKUP_DIR, `app.asar.${version}`);
  if (!fs.existsSync(backup)) {
    log(`No backup for ${version}; installed app is ${readArchive(ASAR).text.includes(MARKER) ? "patched" : "unpatched"}.`);
    return;
  }
  const tmp = `${ASAR}.t3xt-tmp`;
  fs.copyFileSync(backup, tmp, fs.constants.COPYFILE_FICLONE);
  fs.renameSync(tmp, ASAR);
  log(`Restored original ${version}. Restart T3 Code.`);
}

function status() {
  const archive = readArchive(ASAR);
  const agent = IS_MAC ? `; agent ${fs.existsSync(PLIST) ? "installed" : "not installed"}` : "";
  log(`${appVersion()} at ${ASAR}: ${archive.text.includes(MARKER) ? "patched" : "not patched"}${agent}.`);
}

function xml(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function requireMac() {
  if (!IS_MAC) {
    throw new Error("install-agent/uninstall-agent are macOS only. On Windows/Linux, set up re-apply as described in AGENTS.md.");
  }
}

function installAgent() {
  requireMac();
  const script = fileURLToPath(import.meta.url);
  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array><string>${xml(process.execPath)}</string><string>${xml(script)}</string><string>apply</string><string>--quiet</string></array>
  <key>EnvironmentVariables</key><dict><key>T3_APP</key><string>${xml(ASAR)}</string>${COLLAPSE.size ? `<key>T3_COLLAPSE</key><string>${[...COLLAPSE].join(",")}</string>` : ""}${process.env.T3_THOUGHTS ? `<key>T3_THOUGHTS</key><string>${[...THOUGHTS].join(",")}</string>` : ""}${TOOLS.size ? `<key>T3_TOOLS</key><string>${[...TOOLS].join(",")}</string>` : ""}${QUESTIONS.size ? `<key>T3_QUESTIONS</key><string>${[...QUESTIONS].join(",")}</string>` : ""}${process.env.T3_FIX_WEBHOOK ? `<key>T3_FIX_WEBHOOK</key><string>${xml(process.env.T3_FIX_WEBHOOK)}</string>` : ""}</dict>
  <key>WatchPaths</key><array><string>${xml(ASAR)}</string></array>
  <key>RunAtLoad</key><true/>
  <key>StartInterval</key><integer>1800</integer>
  <key>StandardOutPath</key><string>${xml(LOG)}</string>
  <key>StandardErrorPath</key><string>${xml(LOG)}</string>
</dict>
</plist>
`;
  fs.mkdirSync(path.dirname(PLIST), { recursive: true });
  // Owner-only: T3_FIX_WEBHOOK's URL carries its access token.
  fs.writeFileSync(PLIST, plist, { mode: 0o600 });
  fs.chmodSync(PLIST, 0o600);
  const domain = `gui/${process.getuid()}`;
  try {
    execFileSync("launchctl", ["bootout", `${domain}/${LABEL}`], { stdio: "ignore" });
  } catch {}
  execFileSync("launchctl", ["bootstrap", domain, PLIST]);
  log(`LaunchAgent installed; re-applies after updates. Log: ${LOG}`);
}

function uninstallAgent() {
  requireMac();
  try {
    execFileSync("launchctl", ["bootout", `gui/${process.getuid()}/${LABEL}`], { stdio: "ignore" });
  } catch {}
  fs.rmSync(PLIST, { force: true });
  log("LaunchAgent removed.");
}

const [cmd = "status", ...flags] = process.argv.slice(2);
const quiet = flags.includes("--quiet");
const commands = {
  apply: () => apply({ quiet }),
  "dry-run": () => {
    const archive = readArchive(ASAR);
    if (archive.text.includes(MARKER)) return log("Already patched; run restore first to dry-run against the original.");
    const assets = patchArchive(QUESTIONS.size ? readArchive(ASAR, true) : archive);
    // T3_DRY_RUN_OUT=<file.mjs> writes the patched bundle there, for `node --check`.
    if (process.env.T3_DRY_RUN_OUT) {
      fs.writeFileSync(process.env.T3_DRY_RUN_OUT, assets[0].patched);
      if (assets[1]) fs.writeFileSync(`${process.env.T3_DRY_RUN_OUT}.questions.mjs`, assets[1].patched);
    }
    log("All patches match.");
  },
  restore,
  status,
  "install-agent": installAgent,
  "uninstall-agent": uninstallAgent,
};
if (!commands[cmd]) {
  console.log(`Usage: ${path.basename(process.argv[1])} <${Object.keys(commands).join("|")}>`);
  process.exit(1);
}
try {
  if (cmd === "apply" && quiet) {
    try {
      checkNightlyChecker();
    } catch {}
  }
  commands[cmd]();
} catch (error) {
  if (["EPERM", "EACCES", "EBUSY"].includes(error.code)) {
    error.message += IS_MAC
      ? `\nmacOS blocked writing to the app. Add ${process.execPath} under System Settings → Privacy & Security → App Management, then retry.`
      : IS_WIN
        ? "\nQuit T3 Code completely (including the tray icon), then retry. If it is installed under Program Files, run from an elevated terminal."
        : "\nThe app directory is not writable. Re-run with sudo (e.g. sudo -E node ...) for system installs such as /opt.";
  }
  log(`ERROR: ${error.message}`);
  if (quiet && IS_MAC && !alreadyNotified(error.message)) {
    let called = false;
    if (error.message.includes("T3 changed and this copy doesn't handle it")) {
      let tag = "unknown";
      try {
        tag = `v${appVersion()}`;
      } catch {}
      called = callFixWebhook("failed", tag, error.message);
    }
    notify(`Patch failed${called ? " (fix session requested)" : ""}: ${error.message}`);
  }
  process.exit(1);
}
