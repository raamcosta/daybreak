# Daybreak — design

## Goal

Automate the boring parts of my job.

## What it is

Daybreak is a personal macOS app. It prepares my daily work chores with Claude Code before I start my day. Each chore is a routine: a list of steps, some done by Claude, some by scripts and some by me. A step only changes things in the world when I allow it, and every run ends with a report of what it changed.

It runs only on my Mac, for me only.

Other docs: the Board in [board-design.md](board-design.md), the `daybreak` command line in [command-line.md](command-line.md), and running the app in a browser in [browser-mode.md](browser-mode.md).

## Basics

- **Electron + React.** Rich, editable views are the core of the app, and they are easiest to build on the web.
- **Starts at login** and lives in the Dock (with a count badge) and the menu bar.
- **The scheduler lives in the app.** No `launchd` job. When the app starts or the Mac wakes, it runs whatever it missed.
- **Uses my Claude subscription** by starting the normal `claude` CLI (`claude -p --output-format stream-json`). The app never reads the login token. This keeps the claude.ai connectors (Slack, Atlassian, …) working — they only load with a claude.ai login, not with an API key.

## Words

- **Source** — collects raw data and never writes anything. Example: "my GitHub activity yesterday". Many routines can use one source.
- **Routine** — an ordered list of **steps** that runs on a schedule.
- **Step** — one part of a routine. It gets the output of earlier steps and writes its own. Types:
  - **source** — runs one or more sources;
  - **agent** — a Claude run with a prompt;
  - **script** — a program in the routine folder;
  - **human** — waits for me. The only kind for now is **approve**, a gate: I approve some, all or none of the things the step before proposed;
  - **report** — always the last step: a short account of what the run did and what it changed in the world.
- **Run** — one pass through the steps of a routine.
- **Builder** — a form plus a chat that make and edit routines and sources.
- **Retro** — two extra steps that look at past runs and propose better prompts and scripts.

## Where things live

Routines, sources, runs and app settings live in the **routines folder**, a local git repo with **no remote**. It is `~/routines/` when that folder already exists, else `~/Library/Application Support/Daybreak/routines/`. Settings shows it, with a button to open it. The Board's database and the `daybreak` command line's socket live in the app's data folder instead, `~/Library/Application Support/Daybreak/`.

```
<routines folder>/
  CATALOG.md                      made by the app (see Builder)
  sources/<id>/source.md          frontmatter: icon, reuse, kind, tools, model, ask. Body: prompt (or a run.sh)
  routines/<id>/routine.md          frontmatter: see below. Body: a free description
  routines/<id>/<step>.md          prompts of agent steps
  routines/<id>/<step>.sh, .py …   scripts of script steps

  data/<day>/<source>.md          saved source output, by the day it covers (git-ignored)
  runs/<date>/<routine>/<runId>/   one run (git-ignored)
    run.json                      state of the run and of each step
    routine.json                   the routine as it was when the run started, so a retry runs the same steps
    history.ndjson                failures and retries, for the retro
    <step>/                       one folder per step:
      <day>/<source>.md             source steps: the data of each covered day (<source>.md for a "now" source)
      prompt.md                     agent steps: the full prompt the step got
      output.md                     agent and script steps: the answer
      changes.json                  steps that can write: what they changed
      things.json, approved.json    approve gates: what was offered and what I approved
      report.json, feedback.md      the report, and my "What could be better?" note
  .daybreak/                      app state (git-ignored)
    scheduler.json                where each routine got to
    settings.json                 the Settings screen
    data-by-covered-day           marks that old data was moved to the by-day layout
```

Only the definitions are in git, because those are the files that change over time and that I may want to undo. Run files never change once done, and source data has no useful history.

The app makes a commit when the builder saves and when I approve a retro proposal. Only saved (committed) routines run on their schedule: a routine that the builder form wrote but I have not saved yet is a **draft**, and it shows as "Draft" on the Routines screen.

### `routine.md` frontmatter

- `title`, `description`
- `icon` — the picture next to its name (see [Icons](#icons))
- `schedule` — when it runs: weekly or monthly, and a time (see [Schedules](#schedules))
- `missedRuns` — `each` (one run per missed scheduled day) or `latest`
- `covers` — which days a run covers: `dayBefore` (default) or `sinceApproved` (see [Days a run covers](#days-a-run-covers))
- `skipWeekends` — Saturday and Sunday are never covered
- `model` — default for agent steps
- `herdrWorkspace` — where "Open in terminal" and interactive steps go (default: the herdr workspace in Settings, `routines` unless changed)
- `herdrTab` — the tab "Open in terminal" reuses
- `retro` — `daily`, `weekly`, `monthly` or `off` (default)
- `paused`
- `steps` — the list of steps. A `parallel:` list inside it is a group of steps that run at the same time

#### Schedules

A routine runs either on days of the week or on days of the month, always at one time.

- **Weekly**: `schedule: { days: [mon, wed, fri], time: '08:00' }`. Every day and workdays are weekly too.
- **Monthly**: `schedule: { monthDays: [1, 15], time: '08:00' }` runs on the 1st and the 15th. Days go from 1 to 31. There must be at least one, and each day only once.

Some months are short. When a month does not have a day I picked, the routine runs on the last day of that month instead. So the 31st runs on 30 April and on 28 February (29 in a leap year). If two picked days land on the same last day (the 30th and the 31st in February), it runs only once that day.

Each step has an `id`, an optional `ask` (what I want from it, in my words) and `inputs` (earlier step ids). Then, by type:

- **source**: `sources`.
- **agent**: `prompt` (a file in the routine folder), `model`, `tools` (extra read tools), `write`, `mode` (`headless` or `interactive`), `browser` (`chrome`, interactive only).
- **script**: `run` (an executable file in the routine folder) and `write`.
- **human**: `kind: approve`.
- **report**: `show` (outputs to show in full) and `focus` (what to put first).

Example (Nightly CI):

```yaml
steps:
  - id: collect
    type: source
    sources: [ci-nightly]
  - id: analyse
    type: agent
    inputs: [collect]
    prompt: analyse.md
  - id: report
    type: report
    inputs: [analyse]
    show: [analyse]
```

### Icons

A routine or a source can have an `icon`: a small picture that shows next to its name. It shows on the Routines and Sources cards and detail views, in the Today sidebar, in History, in the run pane and in the builder.

- The value is the name of an icon from a short list of about a hundred, such as `calendar`, `git-pull-request`, `bug`, `mail` or `receipt`. The list lives in one place in the code (`src/shared/icons.ts`).
- With no icon, a routine shows `#` and a source shows a database.
- A name that is not on the list does not break the file. The file still loads, the app keeps the name when it writes the file again, and the screens show the default icon. This way a hand edit with a typo, or an icon that later leaves the list, never stops a routine from running.
- The builder chat picks one as its last step, from the list, to say what the routine or source does. It keeps an icon that is already set, unless I ask for a new one. I can also pick one myself in the form.

## How a routine runs

1. **A run starts** at its scheduled time, or with "Run now". It goes through the steps in order. The steps of a parallel group run at the same time.
2. **Source steps.** A **day source** (`reuse: period`) collects one day: it runs once for each day the run covers. The app passes the day in (the "Collect for …" line of a prompt source; the first argument and `DAYBREAK_DATE` of a script source, which also gets the routines folder in `DAYBREAK_ROUTINES_ROOT`). A day that is over is saved under `data/<day>/`, and every routine that asks for that day later reuses it. A **now source** (`reuse: never`) collects what is true now, once per run; a script gets the run's day in `DAYBREAK_DATE` and the covered days in `DAYBREAK_DATES`. "Get fresh data" runs all sources again.
3. **Agent steps.** The app writes `prompt.md`: the step's prompt, the paths of its inputs, and what to write (`output.md`; `things.json` when a gate comes next; `changes.json` when the step can write). A headless step runs `claude -p` through the run queue. An **interactive** step opens a new herdr tab named `<routine> · <step>` with a normal `claude` session that reads `prompt.md`. I can watch it and step in. The app watches the step folder, and checks every 30 s, and the step is done when `output.md` is there. If the tab is gone twice in a row first, the step fails. Interactive steps need herdr, and they skip the run queue.
4. **Script steps** run as normal programs from the routine folder, with `DAYBREAK_INPUTS` (a folder with the input files), `DAYBREAK_OUT` (the step folder) `DAYBREAK_DATE` and `DAYBREAK_DATES` (the covered days). A file that is not executable fails the step.
5. **Approve gates.** The run waits and shows on Today. I can edit the blocks of each thing, then approve some, all or none. The next steps get only `approved.json`. If I approve none, the steps up to the report are skipped.
6. **The report.** The app collects every `changes.json` into "What changed", with links. A Sonnet run writes 1–3 sentences of summary. The report warns when a step that can write recorded no changes, and when an interactive step that can write could use any tool. It waits on Today until I click Done (with an optional "What could be better?" note) or Dismiss.
7. **Failures.** When a step fails, the run stops and shows the error. An agent step can fail on purpose: it writes the reason in `failed.md`, for example when a page it must change does not exist yet. "Retry from this step" runs the pipeline again from there, and keeps the outputs of the steps before it.

Saved source data in `data/<day>/` is deleted 90 days after its day ends. Runs never expire: a run waits until I act on it or dismiss it. After an app restart, a step that was running fails with "The app stopped while this step ran", except an interactive step whose tab is still open. In the Herdr app, an interactive step's terminal is labelled `claude.park=never`, so a tool that puts idle Claude panes to sleep leaves it alone: replacing the pane would end the step.

### Retro

When the retro is due (`daily`, `weekly` or `monthly`, and no earlier run in the same day, week or month had one), the run gets two more steps after the report: **retro**, an agent, and **retro-approve**, a gate. The first run gets a retro too, because the retro reads the run it belongs to. A run I dismissed before its retro started does not count as a retro. The retro starts when I close the report with Done or Dismiss, so it can read my "What could be better?" note. Its proposals then show as their own row on Today. The retro reads this run and the runs since the last retro: step outputs, failures and retries, my edits at gates, what I did not approve, and my feedback notes. It proposes new text for the routine's prompts and scripts. When I approve a proposal, the app writes that file and commits. The retro can't change `routine.md`.

I can also start a retro myself: "Retro this run" on a run in History, or "Retro…" on a routine on the Routines screen, with a range of days (by default from the last retro to today). This opens a builder chat for the routine, not a step. Its first message gives Claude the run folders and what to look for. Claude tells me what it found, proposes changes and asks which ones I want, and it writes nothing until I agree. Because I am in the chat, it can change `routine.md` too. I save the changes with the chat's Save, as in any builder chat.

### Days a run covers

Each run covers some days, and its day sources collect them (`covers` in `run.json`). The agent prompts say which days, and list the source files by day.

- **The day before each run** (`covers: dayBefore`, the default): one day. With `skipWeekends`, a Monday run covers Friday.
- **Every day since my last approved run** (`covers: sinceApproved`): every day after the routine's **bookmark** up to yesterday, at most 14. The bookmark is the last day covered by a run where I passed the first gate (approving any number of things, even none), or clicked Done on the report when the routine has no gate. Dismissing a run does not move it. It is worked out from the run files, so it is never out of sync. With no bookmark yet, the run covers the day before.

With `sinceApproved`, a new run **replaces** older runs of the routine that have not passed their first gate: they get the state "Replaced", with a link to the newer run. A run past its gate is never replaced. The newer run reuses the days they already saved. "Run now" asks first when it would replace a run that waits at its gate, because edits there are lost. The scheduler starts only one run for these routines, whatever `missedRuns` says.

### Missed runs

When the Mac was asleep or off, the app runs missed routines as soon as it can. With `missedRuns: each`, a routine gets one run per missed scheduled day (e.g. the journal); with `latest`, one run for the newest missed day only. This works the same for monthly routines: a routine on the 1st and the 15th that missed both gets two runs with `each`, and one run for the 15th with `latest`. A run is for the day it is scheduled on (`forDate` in `run.json`), so a monthly run on the 31st that fell on 30 April is for 30 April. A new routine only runs for today, never a backlog. Catch-up makes at most 10 runs per routine.

Nothing starts while the Mac sleeps. With the lid closed, macOS wakes for a few seconds now and then, and timers run in those short wakes. A run started then would freeze when the Mac sleeps again. So the app counts the Mac as asleep from the moment it goes to sleep until I open it or unlock it, and the missed runs start then. For the same reason, the time limits on scripts (10 minutes) and Claude runs (30 minutes) count only the time the Mac is awake: a run that is busy when I close the lid goes on when I open it.

A saved routine whose files have unsaved changes (or that uses a source with unsaved changes) is **being edited**. Its scheduled runs wait, because half-done files would run. They start on the next scheduler tick after I save or discard the changes, with the same catch-up rules. The Routines screen shows "Being edited", and "Waiting: save or discard your changes in the builder" when a run waits. "Run now" still works, on the files as they are on disk, so I can try my changes.

## Safety

The rules don't depend on prompts:

- **Every step is read-only unless I tick "Can write"** (`write: true`) for it.
- **Read-only agent steps, sources and the report summary** get a `PreToolUse` hook that blocks every tool not on a read-only list, with `--permission-mode dontAsk` when headless (an interactive read-only step gets the hook and `--allowedTools`). Tools from MCP servers count as read-only when their names only read, like `get…`, `list…` or `search…`. They may write files only in their own step folder.
- **They may also run read-only shell commands.** The CLI sometimes has no Grep or Glob tool, and then Bash is the only way to search files. The hook allows one simple command at a time (no pipes, `;`, `$` or redirects) from a short list: `ls`, `find`, `grep`, `rg`, `cat` and other file readers, `git log`/`status`/`diff` and similar, and `gh` commands that only read (`gh api` only for GET). Flags that write or run other programs, like `find -delete` or `git diff --output`, are blocked. `--allowedTools` can't say this, so it gets plain `Bash` and the hook does the real check. The builder chat gets the same rule.
- **The builder chat may also remove files, but only in its own folder.** When a change makes a prompt or script unused, the chat can run `rm` on it. The hook allows `rm` only with plain file names: no flags, no globs, no folders and no links, and each file must be in the folder of the routine or source the chat builds. The routines folder is a git repo, so Discard brings a removed file back.
- **Agent steps that can write** get the most the mode allows: `--permission-mode bypassPermissions` when headless, `--permission-mode auto` in a herdr tab. The app can't limit them, so the report is my control: every change must be in `changes.json`, and the report warns when one is missing.
- **Scripts** run as normal programs. `write: true` only tells the report that they may change things.
- **The Approve and Done buttons always belong to the app.**

## Usage limits

- Runs go one after another, at most two at a time ("Runs at a time" in Settings, 1 to 8).
- Default models: Sonnet for sources and report summaries, Opus for agent steps (changed in Settings). Each source, routine and step can change it.
- When the usage limit is hit, the queue stops and the app shows when it will continue.

## UI

### Design system

Our own, and much simpler than either app. We take ideas from how T3 Code and Slack look; we don't copy their design systems.

Ideas from T3 Code:

- Quiet greys with one blue accent; thin, faint borders in dark mode.
- Four status colors (blue info, green success, amber warning, red error), each with a light tint for backgrounds.
- System font, SF Mono for code, small text for badges and counts.
- Dense, desktop-sized controls and a small corner radius.

Ideas from Slack (from screenshots of the desktop app, dark mode):

- **Soft dark, not black:** charcoal background, a slightly different shade for the sidebar, thin dividers.
- **Icon rail** on the far left: icon with a small label under it, and a red pill badge with the count. In Daybreak its order is Board, Today, History, Routines, Sources, with Settings at the bottom. The app opens on the Board.
- **Sidebar:** bold app name at the top, a "Find…" field, sections with an icon and a name, rows with a small leading glyph. The selected row is a lighter rounded block. Small sparkle-like markers show status.
- **Messages as the main unit:** avatar, bold name, small grey time, then the text. An "APP" tag next to bot names. A bot message can start with a status icon and a bold title ("deploy waiting for approval") — a very good fit for Daybreak items.
- **Cards that group a conversation** (Threads view): rounded border, a header with the channel name and a grey subtitle, and "Show 24 more replies" as a blue link.
- **Unread line:** a thin red line with "New" on the right marks where unread items start.
- **Date pill** ("Today ⌄") floating over the list.
- **Small chips:** reactions, and mentions with a tinted background (a different tint for "me").
- **Inline code:** monospace on a tinted background with a warm text color. Links in blue.
- **Composer:** a rounded, bordered box with tools on top and actions at the bottom, send button on the right.

How we mix them for Daybreak:

- Slack's warmth and structure: charcoal dark mode, icon rail with count badges, items shown like bot messages with a status icon and bold title, routine cards like the Threads view, the red "New" line.
- T3 Code's restraint: fewer colors, one blue accent, the four status colors, dense controls, small text for metadata.

### Screens

- **Today** — one row for each run that waits for me (a gate, a report or a retro gate), then failed runs and running runs. The run pane has a step bar (click a step to see its output, or to open it in the terminal), the approve gate, or the report.
- **History** — every run, by routine, newest first. Old runs open read-only, with "Retro this run".
- **Routines** and **Sources** work the same way. Each starts with a grid of cards, one per routine or source, and a "New routine" or "New source" button at the top right. A card shows the name, the description and two short facts: the schedule and the last run for a routine, the kind, period and how many routines use it for a source. A file that can't be read gets a red card with its error and "Edit". Click a card to open it in full; "Back" (or Escape) goes back to the grid.
  - A **routine** shows its schedule, retro, last and next run, its steps as the same graph as the builder (to look at only), and "Run now", "Pause", "Edit" and "Retro…".
  - A **source** shows its kind, `reuse` setting, model, tools, the routines that use it, its latest output, and "Edit" and "Run now".
- **Settings** — models, runs at a time, terminal app, which herdr to use (the herdr TUI or the Herdr app), the T3 projects, the default herdr workspace, workspace folders, the deadline notice (default 15 minutes before), open at login, the routines folder, and the Board's own section (see [board-design.md](board-design.md)).

On first launch the app is empty, with one button: "Create your first routine".

The sidebar can be hidden with the sidebar button at the left of the title row, or with Cmd+\. Each screen remembers its own choice, also after a restart. With nothing saved, it is open on Today and the Board (the screens with their own sidebar sections) and hidden on the others. While it is hidden, nothing gets lost:

- "Find…" moves to the right of the title row.
- "Back to the builder" and the runs status become small icons at the bottom of the icon rail, above Settings. Hover them to see the full text.

### Blocks

Things at a gate use the standard blocks: editable markdown with a diff, a form, a table row editor, a checklist, and links with "Open" buttons.

### Notifications

- One when a run waits for me ("The report is ready", "Waiting for your approval at …", "The retro has ideas to approve"). A click opens that run. While the window is focused, it is a toast instead.
- One when a step fails. The title is `Standup failed` and the text below is `At "analyse": MCP server timed out`. It shows the first line of the error, cut short if it is long. A click opens the run at the failed step. While the window is focused, it is a toast with a red error icon instead.
- Each failure tells me once. If I retry and the step fails again, I hear about it again.
- Only failures that happen while the app runs tell me. When the app starts, it does not tell me about runs that failed before, or about steps it finds cut off ("The app stopped while this step ran", or a closed terminal tab). Those show on Today. Otherwise every launch would bring the same old failures again.
- Dock badge with the count of runs that wait for me. Failed runs don't count, the same as the Today badge: they show on Today with a "failed" mark instead.

### Open in terminal

Every run step and builder chat has it. The app goes to the herdr workspace (`routines`, or the routine's `herdrWorkspace`; created if missing) and the tab named by `herdrTab` (or `<routine> · <step>`). A missing tab is created; an existing one gets a new pane, so what runs there keeps running. It then runs `claude --resume <session-id>` when the step had a Claude session, or a new session that knows the step's folder, and focuses the tab.

Settings can give a workspace a folder (e.g. `app` → `~/code/my-app`). New tabs open there, and Claude gets it with `--add-dir`. A resumed run still runs from where it started, because Claude Code only resumes a session from the folder it started in.

"Which herdr" in Settings picks where this happens:

- **herdr TUI** (`src/main/terminal/herdrTui.ts`): herdr runs in a terminal. The "Terminal app" setting names it (default Ghostty), and for now only Ghostty is supported. The app drives it with the `herdr` CLI.
- **Herdr app** (`src/main/terminal/herdrApp.ts`): the Herdr desktop app. The app drives it with `herdr-app` (spaces, tabs, panes, focus) and reads Claude's session id with `hc`. A herdr workspace is a Herdr space. The app passes each command's arguments as one JSON object, e.g. `herdr-app do tab.new '{"space":"…","name":"…","argv":[…]}'`. A new pane gets no folder of its own, so its command starts with `cd <folder> &&`. Daybreak never closes anything in Herdr.

With either one, when herdr isn't running, "Open in terminal" opens a plain terminal window instead.

**T3 Code next to herdr.** With folders in "T3 projects", the commands go through a small router (`src/main/terminal/t3.ts`). Routines always run in herdr, since a T3 thread can't take Claude's flags. A link to a thread (`t3:` ids) opens it in T3 Code with `open -a "T3 Code (Beta)" <the thread's link>`. New Claude work for a card in a T3 folder starts as a T3 thread (`t3 thread start`, with the newest thread's model), even where herdr would have put it, and so does work beside one of the card's threads. T3 sends the card as the thread's first message, so Claude starts on it at once. Resuming a session that T3 has a thread for brings up that thread; T3 picks it up again on the next message. Everything else goes to herdr as before.

## Builder

Two parts:

1. **A form** for the fixed parts. There are two forms:
   - **Routine** (from the Routines screen): title with its icon, description, id, schedule (Daily, Workdays, Weekly with days, or Monthly with days of the month, and a time), the days it covers, skip weekends, paused, model, herdr workspace and tab, retro, and the steps. The steps show as a graph from top to bottom, with steps that run at the same time side by side; I click a step to edit it next to the graph, and the steps it reads are marked. A + on the line between two steps adds a step there. Each step has its type, inputs, "Can write", the source picker, interactive mode, and an "Ask" box. The report step is always last. The source picker only shows sources that exist; new sources are made on the Sources screen.
   - **Source** (from the Sources screen): title with its icon, id, description, what it collects (one day, or what is true now), kind (Claude prompt or `run.sh`), model and read tools (prompt only), and an "Ask" box: what data it should collect.

   The icon button next to the title opens a grid of every icon on the list, plus "Default".

   Problems show next to the form while I type.

2. **A chat** (`claude -p --resume` per message) that does the rest. On save, the app writes `routine.md` or `source.md` (a source keeps its prompt). The chat opens with the list of what to build when:
   - a routine: an agent or script step is new, its Ask text changed, or its file is missing; or a source step gained or lost a source, so the steps that read it must change;
   - a source: it is new, its Ask text or kind changed, or its prompt (or `run.sh`) is missing or empty.

   It asks me questions, proposes improvements, and writes the prompts and scripts. As its last step, it sets the icon when there is none yet. If nothing needs building (e.g. I only changed the schedule or the period), the app just commits. "Ask Claude anyway" always opens the chat.

There is one builder at a time. It stays open while I visit other screens. Opening the builder for something else closes its chat, so the app asks first.

"Discard changes" puts the files of that routine or source back as they were at the last save, and closes the chat. A draft that was never saved is deleted, and the confirm says so.

The screens reload their lists of routines and sources whenever a file under `sources/` or `routines/` changes, from a form, the chat or a hand edit, and after a save. A new source shows in the routine form at once, and an open form keeps what I typed.

Once its file exists, a form writes my edits to it a moment after I stop typing, and at once when I switch to the chat. Nothing is committed: the chat's Save commits what is on disk, so my form edits must be there. The chat hears about the change at the start of my next message, with what it must build (e.g. `run.sh` when I made a source a script). A form with problems, or a new one that was never submitted, is not written.

The form follows its own file the other way too. When the chat (or a hand edit) changes the file and I have no edits in the form, the form shows the new values. When I do have edits, it keeps them and says that the file changed: I pick "Load the file" or "Keep my edits", and Save waits until I do. A write only goes through if the file is still the one the form last saw, and never while the chat is answering, so the form can't write over a change it has not shown me.

The chat first reads `CATALOG.md`, which the app rebuilds before each builder session and after each change. The catalog lists all sources (with a description and a short sample of their latest output), all routines by their steps, connected MCP servers (`claude mcp list`), skills, and the standard blocks. The builder reuses sources when it can, and says so when it creates a new one.

## Tests

A fake `claude` binary replays recorded `stream-json` output, and herdr is faked too. Tests cover the scheduler, catch-up, each step type, gates, the report, retries, the retro and the builder form. **Tests never call the real Claude.**
