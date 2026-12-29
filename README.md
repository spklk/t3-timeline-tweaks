# t3-timeline-tweaks

An unofficial local patch for the [T3 Code](https://github.com/pingdotgg/t3code) desktop app.
It makes the agent's thinking readable, keeps it expanded, and makes it obvious when the agent is
still working.

What it changes:

- work groups (tool/thinking runs) start expanded
- finished turns stay expanded under a clickable "Worked for Xs" header; one click folds the turn away,
  and reopening it brings back the rows you had open
- "Thought" rows start expanded
- command and tool rows start expanded, so their output shows without a click; long output still
  scrolls inside T3's own height cap
- a turn lists all its subagents instead of the first 3 behind an "N more" toggle
- clicking still collapses (or opens) any of these, and that choice sticks when the row scrolls away
- thinking text is muted (`text-secondary-label`) and smaller than replies (`text-xs`, 12px vs 14px), with a
  thin line down its left edge; `T3_THOUGHTS` changes this (see below)
- the "Working for Xs" timer sits at the bottom of the timeline while the agent works, instead of
  under your message where expanded output scrolls it out of view; it shimmers like "Thinking" and
  uses small italic text in the thinking color so it reads as a status line; its text is the muted
  icon grey (like the brain icon) so the white shimmer band stands out
- the thinking panel's 384px max-height cap and its own scroll container are removed (no inner scrollbar)
- the tool-call group is no longer capped at min(18rem, 50dvh); it grows with its content instead of scrolling
- an approval prompt shows the whole command it asks about instead of scrolling it after 10 lines
- optional tool-row styling with `T3_TOOLS` (see below): smaller titles, a box around expanded details,
  and shorter titles (no leading `cd <dir> &&`, home directory as `~`)

Upstream discussion: https://github.com/pingdotgg/t3code/discussions/12149

## Install

The easiest way: point your coding agent (Copilot, Claude Code, Codex, ...) at this repo and ask it to
**"install t3-timeline-tweaks following AGENTS.md"**. [AGENTS.md](AGENTS.md) walks it through
detection, applying, keeping the patch applied after T3 updates on macOS, Windows and Linux, and fixing
the patches when a new T3 build breaks them.

By hand on macOS (Node.js 18+, no npm dependencies):

```sh
git clone https://github.com/spklk/t3-timeline-tweaks.git ~/repos/t3-timeline-tweaks
cd ~/repos/t3-timeline-tweaks
node t3-timeline-tweaks.mjs dry-run          # check the patches match your T3 build
node t3-timeline-tweaks.mjs apply            # patch; the original is saved in ./backup
node t3-timeline-tweaks.mjs install-agent    # re-apply automatically after T3 updates
```

Then restart T3 Code. If `apply` fails with `EPERM`, add the `node` binary printed in the error under
System Settings → Privacy & Security → App Management and retry.

Platforms: the patch itself works anywhere T3 Code desktop runs. Automatic re-apply (`install-agent`)
is built in on macOS only; for Windows and Linux, AGENTS.md describes a launcher/scheduled task and an
apt hook. The app is found automatically (Nightly preferred); set `T3_APP` to an app directory or
`app.asar` to override.

## Commands

```sh
node t3-timeline-tweaks.mjs status           # patched? agent installed?
node t3-timeline-tweaks.mjs dry-run          # check patches still match current build
node t3-timeline-tweaks.mjs apply            # patch (backup in ./backup)
node t3-timeline-tweaks.mjs restore          # put the original app.asar back
node t3-timeline-tweaks.mjs install-agent    # macOS: re-apply automatically after updates
node t3-timeline-tweaks.mjs uninstall-agent  # macOS
```

## Keyboard shortcuts

Press **Cmd+Option** on macOS or **Ctrl+Alt** elsewhere, plus one of these keys:

| Key | Toggles |
|---|---|
| `O` | Everything |
| `U` | Finished turns |
| `G` | Tool groups |
| `R` | Thinking rows |
| `X` | Command and tool rows |
| `S` | Subagent lists (only in turns with more than three subagents) |

Shortcuts work in the message box, but not in the terminal. They change the current defaults for all
threads and clear manual choices for the affected items. Thinking and tool rows share those choices,
so toggling either can reset both. **Everything** collapses all kinds if any kind defaults to open;
otherwise it opens all of them. With `ok-rows`, collapsed command and tool rows still show failures.
On restart, `T3_COLLAPSE` sets the defaults again.

## Settings

Each "start expanded" default above can be switched off with `T3_COLLAPSE`, a comma-separated list
of `turns` (finished turns), `groups`, `thinking`, `rows` (command/tool rows) and `subagents`. Those keep
T3's collapsed default. `ok-rows` is `rows` except that failed commands and tools stay open (T3's
own "tool call failed" check: exit code, failed or declined status, error output):

```sh
T3_COLLAPSE=rows,subagents node t3-timeline-tweaks.mjs restore
T3_COLLAPSE=rows,subagents node t3-timeline-tweaks.mjs apply
T3_COLLAPSE=rows,subagents node t3-timeline-tweaks.mjs install-agent   # macOS: the agent keeps the choice
```

To change it later, run those three again with the new list (`restore` first, since `apply` skips an
already patched app).

To keep tool activity closed but still read everything the agent wrote, collapse all but `turns`:
`T3_COLLAPSE=groups,thinking,rows,subagents`. Finished turns then stay open, so every text part of a
turn stays visible.

T3's own Settings → Activity → **Tool calls in chat** filters rows on top of the patch, and changes take effect
without re-applying the patch. **Hide successful** removes commands, edits and searches that succeeded and
keeps failed ones. **Hide all** removes them all but keeps thinking and every agent message. **Zen** also never
folds turns, but it shows only the message T3 picks as each turn's final answer. That is the same guess that
folds the wrong message, so the rest of the agent's text is hidden.

Thought styling is set the same way with `T3_THOUGHTS`, a comma-separated list. Thoughts are always
muted grey; the list adds the rest:

| Option | Effect |
|---|---|
| `small` | smaller than replies (otherwise reply-sized) |
| `italic` | italic text |
| `line` | faint line down the left edge |
| `strong-line` | darker line instead |
| `plain` | none of these |

The default is `line,small`. For the older italic look without a line: `T3_THOUGHTS=italic,small`, used with
`restore`, `apply` and `install-agent` like `T3_COLLAPSE` above.

Tool rows are styled with `T3_TOOLS`, also a comma-separated list; when it is unset they look as in T3:

| Option | Effect |
|---|---|
| `small` | command/tool row titles and tool-group headers smaller than replies |
| `box` | expanded tool details (command, arguments, output) in a bordered box |
| `short` | command titles without a leading `cd <dir> &&` or `cd <dir>;` (quoted directories too); file titles show `/Users/<name>` or `/home/<name>` as `~` |

For example `T3_COLLAPSE=ok-rows T3_TOOLS=small,box,short` keeps successful commands folded, opens failed
ones, and keeps tool rows visually quieter than the agent's replies. The patched bundle has to stay the
same size as the original, so a few option combinations leave little room; if a T3 update makes one too
large, `apply` reports `grew by N bytes` and writes nothing.

`T3_QUESTIONS` optionally styles pending question cards. Leave it unset for T3's original appearance,
or select any of these comma-separated options:

| Option | Effect |
|---|---|
| `heading-size` | question heading uses normal reply size instead of small text |
| `heading-color` | question heading uses the full foreground color |
| `detail-size` | expanded question detail uses smaller text |
| `detail-color` | expanded question detail uses the muted secondary text color |

For the full treatment, use `T3_QUESTIONS=heading-size,heading-color,detail-size,detail-color`.
Answer choices and controls are unchanged. As with `T3_TOOLS`, restore before changing the options,
then pass the same settings to `apply` and `install-agent` (macOS), or your re-apply job.

Restart T3 Code after apply/restore. On macOS, after a T3 update the agent re-patches within seconds
(or 30 min at worst). It waits until the new version has started, because macOS checks an updated
app's signature on its first launch and would report a patched one as damaged. If T3 relaunched less than 2 minutes earlier (the usual case right after an
update) the agent restarts it once more by itself. Otherwise T3 may be running sessions, so it asks first with
a "Restart now" / "Later" dialog (it closes itself as "Later" after 10 minutes). A second restart within a
minute (an update relaunching T3 right after the agent's restart) also asks first, so a restart loop
cannot happen and an unpatched T3 never keeps running unnoticed. Log: `~/Library/Logs/t3-timeline-tweaks.log`.
Keep the clone where it is: the agent and the backup live in it.

## How it works and caveats

It edits the minified timeline bundle (`ReadOnlyThreadTimeline-*.js`), the `index.html` start page,
and optionally the question-card bundle inside T3's `app.asar`. Each file keeps the same byte size,
and the archive's integrity hashes are updated.

- Every patch must match an exact number of times, or nothing is written. When T3 ships code the
  patches don't recognise, `apply` aborts and the app stays untouched. The re-apply job then pulls this
  clone (fast-forward only) and applies again once a fix is published, except when it runs as root (the
  Linux apt hook), and the macOS agent notifies once per T3 version and error. If no fix is
  published, AGENTS.md section 6 explains how to update the regexes.
- This modifies a signed app. It is not supported by T3; use it at your own risk.
  `restore` (or reinstalling T3 Code) undoes it.
- To update an already patched copy on the same T3 version, restore before applying. If a restart
  still shows the old timeline, use **View → Force Reload**.
- Last verified against `0.1.19-nightly.20261229.6965`. Only nightly builds have been checked.

## Getting fixes

When a T3 update breaks the patch, a fixed version usually follows here. The macOS and Windows re-apply
jobs get it by themselves: when the patch stops matching, they pull this clone (fast-forward only, so
conflicting local edits block it) and apply again. The Linux apt hook runs as root and skips the pull, and
without a re-apply job nothing updates your clone. To hear about fixes, click **Watch → Custom → Releases**
on GitHub; a release is published automatically whenever the script changes. Then, from your clone:

```sh
git pull
node t3-timeline-tweaks.mjs apply
```

The GitHub Actions workflow also checks newly published T3 nightlies every three hours, and rechecks the
latest three when the patch changes. It dry-runs a covering set of option combinations (`PROFILES` in
`scripts/check-t3-nightly.mjs`) and syntax-checks each result. A matcher failure on the newest nightly
opens an issue labelled `t3-compatibility`, or comments on the open one; the issue closes once the newest
nightly passes again. Download and archive errors fail the workflow instead. On macOS the re-apply job
reads the verdict on the newest nightly and warns on the desktop when it breaks the patch, usually before
T3 installs it (best effort: T3 can update between checker runs). To run the same checks on a local
archive: `node scripts/check-t3-nightly.mjs --local <app.asar>`. The workflow never changes
the app or edits the patch. Assign a Copilot agent manually if you want it to investigate, and review any
proposed fix before merging.

On macOS the re-apply job can also start a fix at once: set `T3_FIX_WEBHOOK` to a URL and pass it to
`install-agent`. Whenever the job notifies that a T3 build breaks the patch (the early warning or a failed
apply), it also POSTs `{"source": "t3-timeline-tweaks", "kind": "upcoming" | "failed", "tag", "installed",
"message"}` as JSON to that URL, for example a T3 scheduled task with a webhook trigger whose prompt runs
AGENTS.md section 6. Such a prompt only receives the fields it names, so it must contain `{{body.kind}}` and
`{{body.tag}}`. The URL is kept in the LaunchAgent's plist, readable only by you. For a nightly that is
not installed yet, `node scripts/check-t3-nightly.mjs --download <tag> <dir>` fetches its `app.asar`.
