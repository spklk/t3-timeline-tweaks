# Agent guide: install t3-timeline-tweaks

You are installing a patch for the user's T3 Code desktop app and keeping it applied across T3 updates.
`README.md` lists what the patch changes. Everything happens through one dependency-free script:

```sh
node t3-timeline-tweaks.mjs status | dry-run | apply | restore | install-agent | uninstall-agent
```

Rules:

- Keep this clone where it is. The backup (`./backup`) and any scheduled re-apply job point at it.
- Never edit `app.asar` by hand and never "force" a patch. The script refuses to write when a patch
  does not match exactly; that is the safety net.
- Some steps need the user (OS permission dialogs, quitting T3 Code). Tell them exactly what to do and wait.
- Maintainers may keep machine-specific notes in an untracked `AGENTS.local.md` next to this file; read it when present.

## 1. Preconditions

- Node.js 18+ (`node --version`). Install it if missing.
- T3 Code desktop installed. `status` prints the `app.asar` it found:

  ```sh
  node t3-timeline-tweaks.mjs status
  ```

  If it is not found or is the wrong install, set `T3_APP` to the app bundle/install directory or directly
  to `app.asar`. Nightly is preferred over stable when both exist. Typical locations:

  | Platform | app.asar |
  |---|---|
  | macOS | `/Applications/T3 Code (Nightly).app/Contents/Resources/app.asar` (or `T3 Code.app`, or `~/Applications`) |
  | Windows | `%LOCALAPPDATA%\Programs\<T3 Code dir>\resources\app.asar` (per-user NSIS install) |
  | Linux `.deb` | `/opt/<T3 Code dir>/resources/app.asar` |
  | Linux AppImage | read-only; see below |

  The script searches those roots for a directory whose name contains `t3code`/`T3 Code`. If the
  directory name differs, find it with a search for `app.asar` and set `T3_APP`.

## 2. Check and apply (all platforms)

```sh
node t3-timeline-tweaks.mjs dry-run   # must print "All patches match." (or "Already patched")
node t3-timeline-tweaks.mjs apply
node t3-timeline-tweaks.mjs status    # must say "patched"
```

If `dry-run` reports `matched Nx, expected Mx`, the user's T3 build differs from the one the patches
were written for. Go to section 6; do not continue with `apply`.

Permission errors on `apply`:

- **macOS `EPERM`**: the user must open System Settings → Privacy & Security → App Management and add
  the `node` binary printed in the error (`open "x-apple.systempreferences:com.apple.preference.security?Privacy_AppBundles"`
  opens the pane). You cannot grant this yourself.
- **Windows `EBUSY`/`EPERM`**: T3 Code holds the file open. Ask the user to quit it fully (tray icon too),
  then retry. Under `Program Files` an elevated terminal is needed.
- **Linux `EACCES`**: `/opt` is root-owned. Run with `sudo -E env "PATH=$PATH" node t3-timeline-tweaks.mjs apply`.

Then ask the user to restart T3 Code.

Options (see README.md): `T3_COLLAPSE` (comma list of `turns`, `groups`, `thinking`, `rows` or `ok-rows`,
`subagents`) keeps those starting collapsed; `T3_THOUGHTS` (comma list of `small`, `italic`, `line`,
`strong-line`, or `plain`; default `line,small`) sets how thinking text looks; `T3_TOOLS` (comma list of
`small`, `box`, `short`; default none) styles tool rows. If the user sets any of them, it must also reach
every re-apply job below: on macOS run `install-agent` with it set; on Windows set it as a user
environment variable like `T3_APP`; in the Linux apt hook put `T3_COLLAPSE=... T3_THOUGHTS=... T3_TOOLS=... `
in front of the node command. The optional `T3_QUESTIONS` setting (see README.md) follows the same
rules and must also reach the re-apply job.

## 3. Keep it applied after T3 updates

Every T3 update replaces `app.asar` and drops the patch, so `apply` has to run again afterwards.
`apply` is idempotent: it exits quietly when the patch is present, so running it often is safe.

### macOS (built in)

```sh
node t3-timeline-tweaks.mjs install-agent
```

This installs a LaunchAgent that runs `apply --quiet` whenever `app.asar` changes, at login and every
30 minutes. Failures show a macOS notification once per T3 version and error (the last one is kept in
`~/Library/Logs/t3-timeline-tweaks.last-error`); every failed run is still logged. Log: `~/Library/Logs/t3-timeline-tweaks.log`.
When a patch stops matching, `apply --quiet` (the macOS and Windows re-apply jobs) first runs
`git pull --ff-only` in this clone and, if that brought a fix, applies again with it. As root it skips the
pull, so with the Linux apt hook the user runs `git pull` and `apply` by hand. The pull never
merges or overwrites local edits; if it can't fast-forward it logs why and the notification stays.
If T3 is not running, the agent waits for it to start before patching: macOS checks a new version's
signature on its first launch, and an already patched app fails that check ("T3 Code is damaged").
When it patches a T3 that started less than 2 minutes ago (just relaunched by its updater), it quits
and reopens T3 itself; macOS may ask once to allow `node` to control T3 Code. An older T3 may be running
sessions, so it shows a "Restart now" / "Later" dialog instead. A manual `apply` never restarts T3. A
second restart within a minute (the time is kept in `~/Library/Logs/t3-timeline-tweaks.last-restart`)
also shows the dialog, so it cannot loop.

If this clone's `origin` runs a nightly checker (a GitHub workflow that records its results on a
`t3-nightly-state` branch), the agent also warns when the checker finds that a nightly newer than the
installed T3 breaks the patch, so it can be fixed (section 6) before T3 updates, and once when the
schedule has not run for over 24 hours. GitHub can stop a schedule silently; disabling and re-enabling
the workflow re-registers it.

With `T3_FIX_WEBHOOK` set, `install-agent` stores that URL and the agent POSTs to it whenever it notifies
that a build breaks the patch, so a fix session can start at once (README.md, "Getting fixes"). Like the
`T3_*` options, pass it again on every `install-agent` run, or the new plist drops it.

The agent runs the `node` binary that ran `install-agent`, and that binary needs the App Management permission
from section 2. With Homebrew the path is version-specific: after `brew upgrade node`, grant the new
path and re-run `install-agent`.

Verify: run `restore`, wait about 15 seconds (launchd throttles restarts to one per 10 s), then
`status` must say `patched` again. If T3 has been running for more than 2 minutes, the restart dialog
appears; "Later" keeps the user's sessions running.

### Windows (set up yourself)

`install-agent` is macOS only. The patch can only be written while T3 Code is closed, so the most reliable
approach is to patch right before launch. Use both of the following:

1. A launcher that applies and then starts T3. Point the user's Start-menu/taskbar shortcut at it:

   ```powershell
   # %USERPROFILE%\t3-timeline-tweaks-launch.ps1
   $node   = (Get-Command node).Source
   $script = "C:\path\to\t3-timeline-tweaks\t3-timeline-tweaks.mjs"
   & $node $script apply --quiet *>> "$env:LOCALAPPDATA\t3-timeline-tweaks.log"
   Start-Process "$env:LOCALAPPDATA\Programs\<T3 Code dir>\<T3 Code exe>.exe"
   ```

   Shortcut target: `powershell.exe -WindowStyle Hidden -ExecutionPolicy Bypass -File "%USERPROFILE%\t3-timeline-tweaks-launch.ps1"`

2. A logon task as a fallback, for when T3 restarts itself after an update:

   ```powershell
   schtasks /Create /F /TN "t3-timeline-tweaks" /SC ONLOGON /RL LIMITED `
     /TR "`"$((Get-Command node).Source)`" `"C:\path\to\t3-timeline-tweaks\t3-timeline-tweaks.mjs`" apply --quiet"
   ```

Fill in the real paths (find the exe next to `resources\`). If you set `T3_APP`, set it for these too
(`[Environment]::SetEnvironmentVariable("T3_APP", "...", "User")`).

### Linux `.deb` (set up yourself)

Updates arrive through dpkg, so an apt hook re-applies after every package operation (it runs as root):

```sh
NODE="$(command -v node)"; SCRIPT="$PWD/t3-timeline-tweaks.mjs"
echo "DPkg::Post-Invoke { \"$NODE $SCRIPT apply --quiet >> /var/log/t3-timeline-tweaks.log 2>&1 || true\"; };" \
  | sudo tee /etc/apt/apt.conf.d/99-t3-timeline-tweaks
```

If the user's node lives in their home directory (nvm, fnm), root can still execute it by absolute path.
The backup is then written by root into `./backup`; that is fine.

### Linux AppImage

An AppImage is a read-only image and replaces itself on update, so it cannot be patched in place.
Recommend switching to the `.deb`. Otherwise: `./T3-Code-*.AppImage --appimage-extract`, set
`T3_APP=$PWD/squashfs-root`, run `apply`, and start T3 from `squashfs-root/AppRun`. Updates then have to be
re-extracted manually.

## 4. Verify with the user

After a restart of T3 Code, in a thread where the agent thinks and runs tools:

- finished turns, "Thought" rows, tool groups, command/tool rows and subagent lists are expanded (unless
  opted out with `T3_COLLAPSE`); a finished turn has a "Worked for Xs" header that folds it on click
- the [keyboard shortcuts](README.md#keyboard-shortcuts) toggle those items without a reload; try them
  from the message box, then use Find to reveal a match inside a folded turn
- thinking text is small and muted with a thin line down its left edge (or as set with `T3_THOUGHTS`)
- tool groups, thinking and approval prompts have no inner scrollbars
- while the agent works, a small italic shimmering "Working for Xs" line sits at the bottom

## 5. Undo

```sh
node t3-timeline-tweaks.mjs restore           # original app.asar back (or reinstall T3 Code)
node t3-timeline-tweaks.mjs uninstall-agent   # macOS
```

Windows: `schtasks /Delete /TN "t3-timeline-tweaks" /F` and remove the launcher/shortcut.
Linux: `sudo rm /etc/apt/apt.conf.d/99-t3-timeline-tweaks`.

## 6. When patches stop matching a new T3 build

First run `git pull` in this clone and `dry-run` again: a fix may already be published. Only if it still
fails, update the patches yourself as below.

The patches edit T3's minified timeline bundle (`apps/server/dist/client/assets/ReadOnlyThreadTimeline-*.js`)
and start page (`apps/server/dist/client/index.html`) inside `app.asar`. The shortcut handler lives in
the start page's boot script. Minified identifiers change between builds, so the regexes use the `ID`
wildcard and anchor on stable strings: class names, `"Working for "`, `expandedWorkGroupIds`,
`calc(min(18rem, 50dvh)`, and so on. Each entry in `PATCHES` has a `name` that says what it does.

To update them:

1. Extract the bundle: `npx -y @electron/asar extract "<app.asar>" /tmp/t3x/out` (errors about unpacked
   files can be ignored). Open the `out/apps/server/dist/client/assets/*.js` file that contains `expandedWorkGroupIds`.
   For a nightly that is not installed yet (an early warning), fetch its archive first with
   `node scripts/check-t3-nightly.mjs --download <tag> <dir>`, and use `T3_APP=<dir>/app.asar` for every `dry-run`.
2. `dry-run` lists every failing patch at once. For each, find its anchor string, look at the new code around it, and adjust `re` and `count`.
   If the feature disappeared upstream, drop the patch.
3. Test without writing to the app. If `scripts/check-t3-nightly.mjs` is present, one command dry-runs
   every option set the nightly checker covers plus the user's own (`T3_*` from the environment, else the
   re-apply job's) and syntax-checks each patched bundle. For an install that is already patched, pass its
   original from `backup/` instead:

   ```sh
   node scripts/check-t3-nightly.mjs --local "<app.asar>"
   ```

   Otherwise dry-run with the user's `T3_*` options (step 5), since combinations like
   `T3_TOOLS=small,box,short` use more of the byte budget, and syntax-check the result:

   ```sh
   T3_DRY_RUN_OUT=/tmp/t3x/check.mjs node t3-timeline-tweaks.mjs dry-run
   node --check /tmp/t3x/check.mjs
   node --check /tmp/t3x/check.mjs.start.js
   ```

   If `T3_QUESTIONS` is set, also syntax-check `/tmp/t3x/check.mjs.questions.mjs`.

   Then `rm -rf /tmp/t3x`.

4. Patched files must not be larger than their originals (the script reports `grew by N bytes`). Keep
   replacements no longer than what they replace.
5. Apply for real, have the user restart T3 Code and check section 4. **Before running a manual `apply`,
   read the re-apply job's `T3_*` options** (macOS: `EnvironmentVariables` in
   `~/Library/LaunchAgents/local.t3-timeline-tweaks.plist`) and pass every one of them — running bare
   `apply` overwrites `app.asar` with defaults and marks it patched, so the re-apply job will not
   restore the user's options on its own. Update "Last verified against" in `README.md`.
6. If this clone has push access to the upstream repo, commit and push the updated script and `README.md`
   to `main` (uncommitted edits also block future `git pull --ff-only` runs, and pushing triggers the
   release workflow so re-apply jobs pick up the fix).
