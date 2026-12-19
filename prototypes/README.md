# Token Ferret interface prototypes

These prototypes are for trying before choosing how Token Ferret should appear. They use the original, full-detail artwork, cut from `assets/source/ferret-sheet.png`, and reuse the production analytics engine (`dist/`, through `shared/engine.mjs`).

The ferret appears only as a **desktop popup** (Option 4), never drawn in the terminal: it comes up by itself when a report runs (Option 1) and with a "Click here" card that opens the dashboard (Option 3). The standalone terminal CLI (Option 2) was dropped.

Nothing here changes the production `/analytics` or `/optimise`. Nothing calls a model, and nothing leaves this computer.

## Try them

```bash
npm run build                      # once: the prototypes use the built engine in dist/
node prototypes/launch.mjs         # a menu of everything below
node prototypes/launch.mjs 1a      # or run one entry directly
```

Entries marked **demo data** use made-up numbers from `shared/sim-data.mjs`, and every screen that shows them says so. Every other entry reads your real Claude Code sessions.

| Key | What you see |
|---|---|
| 1a / 1b | Option 1: the report in the terminal, and the ferret pops up on the desktop with the summary (demo data / your latest session) |
| 1c | Option 1: the status line: usage, pace, spend (demo data) |
| 1d | Option 1: starts Claude Code with the mod and the status line. Then type `/analytics`, `/optimise` or `/dashboard` (add `last 10` to pool sessions, or `demo`) |
| 1e | Option 1: your last 10 sessions pooled into one report |
| 1f | Option 1: `/optimise`: every fix in full, every wasted item, and the detail sections |
| 1g / 1h | Turn the Token Ferret status line on in Claude Code (asks first, keeps a backup) / undo it |
| 3a / 3b | Option 3: the dashboard in your browser (demo data / your sessions) |
| 3c | Option 3: the ferret comes in with "Click here" and opens the dashboard (demo data) |
| 4a–4e | Option 4: the desktop companion on its own (success, error, your session, reduced motion, two runs back to back) |

## At a glance

All figures were measured on this computer: Windows 11, 1920×1080 at 125%, Node 24.

| | 1. Inside Claude Code | 3. Local dashboard | 4. Desktop popup |
|---|---|---|---|
| Where it shows | Claude Code's status line and the conversation | A browser tab | A small window above the taskbar, then gone |
| Ferret detail | None in the terminal: the desktop popup comes up instead | Full resolution | Full resolution |
| Extra model tokens | 0 (command output is display-only) | 0 | 0 |
| CPU | Status line: 0.15–0.6 s per refresh, mostly Node starting up | Analysis only, then about 0 when idle | About 4% of one core while it walks; 0 after it leaves |
| Memory | About 40 MB for each brief status-line run | About 80 MB server, plus the browser tab | About 46 MB, only while visible |
| Works on | Any terminal Claude Code runs in. The commands need a Claude Code build with mods | Windows, macOS, Linux | Windows (prototype); macOS and Linux need native code (see below) |
| Effort to make real | Low (status line) to medium (mod) | Medium to high | High: native code for each OS |

## What every report contains

One report model (`shared/report-model.mjs`) feeds the terminal report, the Claude Code mod, the dashboard and the popup's card, for one session or several pooled (`--last 10`, `/analytics last 10`). It's built to point at what went wrong and what to change, not to list every number. There is no token-type table.

**`/analytics`, the brief view:**

- **Usage**: plan limits first, because on Pro and Max they are what runs out. Claude's and Codex's 5-hour and weekly bars with the time to each reset, Claude's pace (does the 5-hour limit last until it resets?) and what the session cost. Then **All your AI tools**: one row per tool with the tokens used today, in 7 days and in 30 days, and how much of its limit is used, plus Claude's API-equivalent cost for each period.
- **Wasted**: the share and dollar cost of work that bought nothing, each line with a **hotspot pointer**: the exact file, command or time. Plus the cache hit ratio.
- **Context window**: now, peak, growth per request and compactions, with a full-width chart scaled to the whole window: amber past 80%, ▲ under each compaction. Plus the fixed overhead that rides on every request.
- **Agents**: the main thread and each subagent as a tree (model, requests, cost, what it was asked to do, the slowest and any failed calls), what the subagents read before starting, what they handed back, and files more than one agent read.
- **Fix these**: the top three fixes, one line each, with tools that help where the numbers call for them. `/optimise` has the rest.

**`/optimise`, the detail view:** every fix as a card (what happened, evidence, why it costs you, what to try, trade-off, tools that help), then every wasted item, what could be leaner, cost (by model, thread, tool, project and hour, in one panel), every model across the tools for 30 days, cache, context detail and agent detail.

**What counts as waste** (`shared/waste.mjs`):

- files re-read unchanged, and re-read after a compaction;
- the same command, search or fetch repeated with the same output;
- error loops: the same command failing three or more times in a row;
- edits that failed to apply;
- replies you stopped and tool calls that were refused;
- the cache rebuilt after an idle gap, and cache writes never read back;
- MCP servers loaded but never used.

Each wasted request's cost is shared equally between the tool calls it made. Some signals go under "could be leaner" rather than waste: huge tool results, Opus used for reading-only turns (priced against Haiku), course corrections (a heuristic on how prompts start: low confidence) and the fixed overhead.

**Tools that help** (`shared/tool-catalogue.mjs`): a short, vetted list (Pi, Context Mode, lean-ctx). A tool is suggested only when your own numbers show the problem it solves, never twice for one fix, and its savings are labelled as the project's own claim with the trade-off beside it.

**Usage across tools** (`shared/usage-hub.mjs`, `shared/providers/`): Claude, Codex and Antigravity in one place, by tool and by model.

- **Claude**: limits from Claude Code's status line (the last reading is kept with its age; a made-up figure is never shown). Tokens and cost from the transcripts in `~/.claude/projects`, counted the way the production parser counts them (one request per message id, copies in resumed sessions counted once).
- **Codex**: 5-hour and weekly limits and tokens from `~/.codex/sessions/*.jsonl`. Only those logs are read, never `auth.json` or `config.toml`.
- **Antigravity**: tokens by model from `~/.gemini/antigravity-cli/conversations/*.db`, opened read-only. It keeps no limit data locally, and its token counts come from an undocumented format, so they're marked ≈ (low confidence).
- Everything is read-only, and only the lines that carry usage are parsed. A month of logs here was about 750 MB, so each file's requests (time, model, token counts and the message id, never content) are kept in an index in the temp folder, and later runs read only what each file gained since: about a second. The first count takes 20–30 s, so a report starts it in the background and says the totals arrive on the next run.

Some measurements aren't in the engine yet: `shared/metrics.mjs` and `shared/waste.mjs` work them out from the parsed session, and belong in the engine when this moves into `src/`.

## Option 1: inside Claude Code

`option1-plugin/`

- `report.mjs`: the report in the terminal: rounded panels with bars, tables, the context chart and the agent tree. The desktop popup comes up by itself while it runs, and its card shows the session's spend, the plan bars, what was wasted and the top fix (`--no-companion` or `TOKENFERRET_COMPANION=off` turns it off). `--optimise` shows the detail view, `--last 10` pools sessions, `--json` is for the mod.
- `statusline.mjs`: `⦿ Ferret │ usage 5h ▰▰▰▱▱▱▱▱ 41% · resets in 2h 10m · week 12% · codex wk 99% │ pace +14%/h, lasts to reset │ spend $8.51 session · $23.40 today`
  - **usage** always comes first. Claude Code sends the limits only after the first reply of a session, so until then it shows the last reading with its age, or "usage after your first reply".
  - When another tool's limit is at least half used, the one closest to running out joins the usage part (`codex wk 99%`), read from Codex's logs and cached for a minute.
  - **pace**: whether the 5-hour limit lasts until it resets at the current rate, or when it would run out.
  - **spend**: this session, and today across the sessions the line has seen.
  - **context** appears only past 80% of the context window. There is no cache figure.
  - Each plan-usage reading is saved where the production status line saves it (`~/.tokenferret/`), so the reports show plan usage and pace.
- `install-statusline.mjs [--undo]`: turns the status line on in `~/.claude/settings.json` in one step (launcher 1g). It asks first, changes only `statusLine`, keeps the previous value in a backup file, and `--undo` restores it.
- `ferret-lab/`: a Claude Code mod (plugin hooks module) with three commands, and no more:
  - `/analytics`: runs the production engine in a child `node` process and puts the brief view in the conversation as a styled row. The desktop ferret pops up with the summary at the same time.
  - `/optimise`: the detail view, every fix in full.
  - `/dashboard`: starts Option 3. The ferret comes in on the desktop with a **Click here** card that opens it, and the link is also printed in the conversation.
  - All three take `demo`, `last 10` or a session id. There are no model calls, and every command's output is display-only, so the model never reads it.
  - Tested with `tsc`, `claude plugin validate` and `claude plugin test` (5 of 5 passed).

**Why the ferret isn't in the terminal:** Claude Code's chat can only show it as half-block text cells, and hooks can't print images into the transcript (the `terminalSequence` allow-list rejects the OSC 1337 and Sixel sequences). The desktop popup shows it at full resolution and works the same whichever terminal or app Claude Code runs in.

**Limitations:**

- Mods are a new Claude Code feature. The commands need a version that loads plugin hooks modules (tested against 2.1.352).
- `/analytics`, `/optimise` and `/dashboard` are plain names, so in production they would sit beside the plugin's own `/tokenferret:analytics`; one set should go.
- The status line refreshes on events and at a minimum interval of 1 s.
- The popup is Windows-only for now (see Option 4).

**Install and distribute:**

- Status line: one `statusLine` entry in the user's settings, which `install-statusline.mjs` (or a plugin setup step) writes.
- Mod: ships inside the TokenFerret plugin through the existing marketplace. Users get it with `/plugin install`, with no extra dependencies beyond Node, which the plugin already needs.

**To try it:** launcher entry 1d, or:

```bash
claude --plugin-dir prototypes/option1-plugin/ferret-lab --settings '{"statusLine":{"type":"command","command":"node prototypes/option1-plugin/statusline.mjs"}}'
```

## Option 3: local dashboard

`option3-dashboard/`

```bash
node prototypes/option3-dashboard/server.mjs [--simulate] [--open] [--port 0] [--idle-minutes 30] [--cwd <project>]
```

**What it shows:**

- The ferret animates at full resolution, driven by the server's events. It searches while an analysis runs, shows `!!` on success and `??` on error. It also reacts when your latest session changes: refreshes happen at most every 15 s, and only while the tab is visible.
- A **Scope** toggle: "This session" (with a session picker) or "Last N sessions" pooled into one report (5, 10 or 25). The old "Trend over" view is gone.
- A **View** toggle: Analytics (every section) or Optimise (every finding in full, with evidence and fixes). Both draw the same report model as the terminal and the mod.
- **The first screen** is the report's headline and tiles, then **Usage** (plan bars, pace, spend and all your AI tools), **Wasted** (with hotspot pointers and the cache hit ratio) and **Fix these** (the top three, with tools that help, and a link to every fix in full).
- **More detail**, folded away until opened: the context window (scaled to the whole window, the 80% line and compactions marked), the agent tree, cache hits, what fills the context and the biggest repeat costs. There's no token-type breakdown.
- **Optimise** has every fix in full, with its tools, then the detail sections.
- Charts in plain SVG, no libraries, each with hover and keyboard read-outs and a table view.
- Light and dark modes, plus Auto.
- Checked in Chrome with demo data and with real data.

**Security:**

- It listens on 127.0.0.1 only.
- Each start creates a new random token, which the link swaps for an HttpOnly, SameSite=Strict cookie.
- It checks the Host and Origin headers, which blocks DNS rebinding and cross-site requests.
- It accepts GET and HEAD only, and serves a fixed list of files.
- A strict Content-Security-Policy is set: self only, no inline code.
- Errors never include stack traces or file paths.
- It stops by itself after 30 idle minutes.
- At most two sessions are analysed at once, however many are requested.
- Known and accepted for a local tool: browsers send cookies for 127.0.0.1 to every port, so another local web server you visit while the dashboard runs would receive its cookie. Any program that could misuse that could already read the transcripts on disk.
- 19 of 19 server tests pass.

**Limitations:**

- Pooling is slow the first time: the last 10 sessions took about 12 s here (three analysed at a time). Each pool size is cached until a session changes.
- Inside Claude Code it opens through the mod's `/dashboard`: the desktop ferret's "Click here" card opens it (launcher 3c shows this on its own: `option4-companion/popup.mjs --dashboard <url>`). A production `tokenferret dashboard` command would be a small addition to the CLI.

**Distribute:** ships inside the npm package. There's nothing to install and no accounts or hosted services.

## Option 4: desktop companion

`option4-companion/`

```bash
node prototypes/option4-companion/demo.mjs [--simulate] [--error] [--instant] [--cancel] [--twice] [--reduced-motion] [--position corner|beside-terminal] [--scale 1] [--hold-ms 3000] [--stats]
```

**The flow:**

- The ferret walks in from the right edge above the taskbar and sniffs back and forth, with the three sniff lines, while the report runs.
- On success it turns, finds the golden token (`!!`) and shows a card: a title, up to two usage bars (green, gold, then red as they fill), a few lines and an optional button. For a report that's the session's spend, the plan bars, what was wasted and the top fix.
- The card stays for about 9 s, then the ferret walks off and fades. The window closes and the process exits.
- A card with a link (only `http` on 127.0.0.1 or localhost) becomes clickable: one click opens the link and the ferret leaves. Otherwise the window stays click-through. This is how `/dashboard` and launcher 3c use it.
- On error it shows the confused ferret (`??`) and then leaves.
- `report.mjs` (Option 1) brings it up by itself; `popup.mjs --dashboard <url>` brings it up with "Click here". `FerretCompanion.exe --snapshot <png>` renders a card to a file without a window, for checking layouts.

**How it's built:**

- `windows/FerretCompanion.cs` is compiled on first use by the C# compiler that ships with Windows (.NET Framework 4). Nothing is downloaded. The executable is cached in `%LOCALAPPDATA%\TokenFerret\companion\`.
- It's a per-pixel-alpha layered window (`UpdateLayeredWindow`). Every frame is prepared once, and the window only updates when something changes.
- **Never takes focus:** `WS_EX_NOACTIVATE`. **Click-through:** `WS_EX_TRANSPARENT`, lifted only while a card with a link is showing. **No taskbar or Alt+Tab entry:** `WS_EX_TOOLWINDOW`.
- **One window at most:** a named mutex. A second report reuses the ferret already on screen.
- **Rapid finish, cancel and errors:** a request that ends before the ferret has arrived is handled. The ferret also leaves if the requesting process exits without a result (a result already sent is still shown), or after 2 minutes.
- **Reduced motion:** follows Windows' animation setting or `TOKENFERRET_REDUCED_MOTION=1`. It fades in, shows still poses, and fades out.
- **Off switch:** `TOKENFERRET_COMPANION=off`.
- **Settings:** `TOKENFERRET_COMPANION_POSITION`, `_SCALE`, `_HOLD_MS` and `_SPEED`.
- **No background process:** nothing runs when no report is running.

**Measured:**

- About 46 MB working set (40 MB private) and about 4% of one core while walking.
- An earlier WPF version used 95 MB and 13–18% of a core, because WPF draws transparent windows in software. It was replaced.
- Tested: success, error, instant finish, cancel, two runs back to back (one window), reduced motion, and beside-terminal (which falls back to the corner when the terminal is maximised). No process was left behind after any of them.

**macOS (not built):**

- The same design works with a borderless `NSPanel`: `.nonactivatingPanel`, `ignoresMouseEvents = true`, `.floating` level, `canJoinAllSpaces`, and the app set to `.accessory` so there's no Dock icon.
- It could be a small Swift binary. That needs signing and notarising for distribution, or Xcode tools on first run to compile it.
- Alternatively, JavaScript for Automation (`osascript -l JavaScript` with the ObjC bridge) needs no compiler.

**Linux (not built):**

- **X11:** an ARGB window with an empty input shape (click-through), skip-taskbar hints, and the notification window type, via GTK or a small binary.
- **Wayland:** apps can't place their own windows. Only compositors with layer-shell (KDE, wlroots) allow a corner overlay. Elsewhere, the closest alternative is a desktop notification with the ferret image (`notify-send`).

**Electron:** not needed. It would add 150–250 MB of memory and a 100 MB+ download for the same window.

**Distribute:**

- Windows: compiled locally from source on first use, so there's nothing to sign or download.
- macOS: a signed helper binary would be the practical route.
- Linux: X11 is feasible; Wayland would fall back to a notification.
- In production it should ask once before it first appears, and stay easy to turn off.

## Tests

```bash
node prototypes/test-all.mjs     # 96 node tests (waste scan, report model, usage hub, status line, Codex and Antigravity readers, dashboard server) + the mod's 5
```

The prototype tests are named `*.node-test.mjs`, and the mod's test is kept outside the mod (`option1-plugin/mod.test-source.tsx`, copied in while it runs), so the main suite (`npm run check`) doesn't pick them up.

Four independent reviews (two security, two quality) were run over the prototypes. Their confirmed findings were fixed:

- A worker that ends without an answer.
- The mod's report timeout and its reset after failures.
- The mod's `node` now starts from the mod's own folder.
- Duplicate dashboard starts.
- An atomic status-line state file.
- Launcher paths with spaces.
- The companion never breaking a report.
- A cap on the size of the control file read.

## Shared pieces

- `shared/build-assets.mjs`: cuts the 32 frames (idle, searching, success, error) out of the sprite sheet. It removes the magenta background softly, so edges stay clean, and lines each row up on a shared ground line. Writes `assets/frames`, `assets/strips`, `assets/manifest.json` and `assets/contact-sheet.png`.
- `shared/art.mjs`: loads the frames and derives the half-block cells (kept for checks; no view draws them now).
- `shared/report-model.mjs`: the report as data (sections of kv rows, bars, tables, charts and trees, each marked brief or detail), for one session or several pooled. Every view draws this.
- `shared/waste.mjs`: the waste scan, the could-be-leaner signals and the agent tree.
- `shared/metrics.mjs`: other measurements the engine doesn't make yet.
- `shared/tool-catalogue.mjs`: the vetted tools that fixes can suggest.
- `shared/usage-hub.mjs`: every tool's use for today, 7 days and 30 days, with its index.
- `shared/providers/claude.mjs`, `codex.mjs`, `antigravity.mjs`: read-only readers for each tool's usage; `lines.mjs` picks out only the lines that matter in big logs.
- `shared/render-terminal.mjs`: the terminal report: rounded panels, bars, tables, the context chart and the agent tree.
- `shared/engine.mjs`: runs the production engine in a worker. Provides `analyse`, `pooled` (the last n sessions, three at a time), `listSessions`, `history` and `summarise`.
- `shared/sim-data.mjs`: the demo data, shaped like the real engine output.

## Not done

Everything here is a prototype in `prototypes/`, and none of it is committed. Before shipping, the chosen option needs:

- its code moved into `src/`;
- the frames made part of the mascot pipeline;
- tests in the main suite;
- for Option 4, the macOS and Linux builds.
