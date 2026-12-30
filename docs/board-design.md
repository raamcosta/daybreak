# Board: design

The Board is a live kanban of my work day, and a record of what I did and for how long. I never have to update it by hand. It listens to what happens on my Mac and in the tools I use, and Claude helps it make sense of that.

It lives inside Daybreak, but it is a separate part of the app. It does not use routines, sources, steps or the pipeline.

Each decision has its reason. The decisions marked **(hard)** were the difficult ones.

## The screen

- The **Board** is the first item in the rail, above Today.
- **Sidebar:** "Now" (what I'm on, and for how long), time by task today, time by app, time by label, and the state of each input. The "Tracking" mark next to "Now" is also the pause button: a click pauses tracking, and resumes it when paused. The inputs fold to one line by default ("8 working · 1 error"), since most of the time they just work; a click opens the full list.
- **Day ribbon:** 09:00–19:00, coloured by task, with away time hatched and a thin strip that shows when agents worked. My day starts at my first 3 minutes in a row at the Mac from 07:00 on (or a stretch still going), so the Mac waking at night, or a lone input before I go away again (a mouse nudge, a Touch ID prompt), does not start it. The ribbon widens to the left only for my day, not for a blip or an agent before it. Away time before that is the night, so the ribbon does not draw it and the Away total does not count it. Scrolling over the ribbon zooms it around the mouse, down to 15 minutes across, with finer time marks (every 30, 15, 10 or 5 minutes) as it zooms in; scrolling sideways moves along the day; a double-click or "Show the whole day" zooms back out. Clicking a stretch of my time today opens a small menu to put it on a task: pick one of the open tasks (typing filters them), or type a name and press Enter for a new task. The time moves to that task, the task's "Why it's here" says so ("You put the time 10:05–10:20 on it"), and it is logged like my other changes, so a replay of the day does it again. It sets no lock: the rules and the AI may still move that time later. A stretch that has ended can also come off its task ("Take it off its task"), or be away ("I was away": a screen share or a video while I was elsewhere). Time I take off a task stays off: the rules and the AI never put it back (that stretch is marked `kept_off` in the store), but I can still put it on a task. Away time is drawn and counted as away, like time the Mac saw me gone; the task that had it says "You said 10:27–10:31 was away". Both are logged, so a replay does them again; an away decision is about no card, so its card id is empty. The stretch still going has neither: each switch gives it a card again, so the change would not hold. Agent time, away time and past days can't be changed this way.
- **Columns:** Today, In progress, Done.
  - **In progress** has six lanes: **Focused** (pinned, at most one card), **Agents working**, **Waiting for me**, **Waiting on others**, **Ongoing** and **Parked**.
  - **Collapsing.** Each column and each lane folds when I click anywhere on its header bar, so I can focus on the rest. A folded column is a narrow strip with its name and card count; clicking it opens it again. A folded lane keeps its header and count. Which ones are folded is kept across restarts (in localStorage). Adding a task opens Today if it is folded.
  - **Right-click a card** to move it to any other column or lane, or to the bottom of the one it is in. **Drag a card** to put it at an exact spot: a thin line shows where it will land, between two cards or at the top or bottom. This works in its own lane too, to reorder. In Focused the spot does not matter, since it holds one card. Cards keep their order across restarts.
- **Day picker** in the title bar: ‹ Today ›, and a click on the date picks any day. A past day shows read only (its links still open: web pages, and Claude sessions in herdr, which open or resume as herdr is now, not as it was that day), with a toggle: **As it was** (the board saved that day, the default) or **Today's rules** (the day replayed). Going back to today resets the toggle. Days older than about six months only have "As it was". Today is always the live board. See "Past days".
- **Tabs:** under the title bar, **Day** (the ribbon and the columns) and **Analytics** (how I spend my time, by label, over weeks, months and the year). See "Analytics".
- **Topics:** a card in a topic shows a small chip with the topic's name and colour. Clicking the chip shows only that topic's cards. A **Topics** strip under the tabs lists the open topics: click one to show only it, and again (or "Show all") to see every card. With one shown, the strip can rename it, close it, or merge it into another open topic. See "Topics".
- **Detail pane** for the selected card: its topic (pick one, "No topic", or "New topic…"), links (a Claude session or herdr pane that is open in herdr now shows where: the name I gave its pane, or else its tab's name. A click brings up that tab in Ghostty; a herdr pane shows only while it is open, since herdr never reuses a pane id, and not when it is in the same tab as one of the card's Claude sessions, since the Claude row says more and opens the same tab; the link stays on the card either way. A Claude session whose pane is closed shows "closed", and while Claude Code still keeps it (it deletes sessions after 30 days by default) a click resumes it where it ran: a new pane in its tab if the tab is still open, else a new tab with the tab's old name in its workspace, else a new workspace with the old name. The new pane gets the pane's old name, and `claude --resume` runs in the session's folder. If Claude Code gives it a new session id, the card links that one too), **Ask AI** (see "The reasoner"), time today, and "Why it's here" (every move with its reason and who made it). A Slack message shows who wrote it and its first line. In a DM each message outside a thread is its own link, so the messages of one conversation are one row ("Group DM · 17 messages") that opens to them; its arrow opens the newest message in Slack. Links are grouped by kind (Claude, herdr, Slack, branches, PRs, Jira, meetings, other links), each kind named once on its first row, and within a kind they stay in the order they were linked. A card's branches are one row ("17 branches"), closed at first, that opens to them. On the board itself a card is a summary: its label and topic, its Claude sessions as one chip ("Claude · 5 agents", or the one session's name), its Slack as one chip (the conversation's name, or "Slack · 3 conversations"), and each PR and ticket by name. States, branches and other links are in the detail pane.

## Layers

1. **Inputs** write raw **events** into one store. They never reason.
2. **Timeline** turns events into **spans** of time, with code only. This is the history.
3. **Rules** move cards when an event clearly says so (an agent started, a PR merged). Code only.
4. **Reasoner** (Claude) handles the unclear parts: new asks from Slack, naming cards, linking activity to cards that share no key.
5. **Board** is the stored result: cards, their links, their lane, and the trail of moves.

## Decisions

### Where the code lives

- `src/main/board/`, `src/shared/board/`, `src/renderer/features/board/`, `native/activity-helper/`, `extensions/chrome/`.
- It touches existing code only where it must: one call in `wiring.ts`, the rail item, the route, and the preload bridge. Its IPC channels live in its own file and all start with `board:`.
- **Why:** keeping the Board apart stops one engine from taking on too much, as `pipeline.ts` already shows.

### Storage

- **SQLite**, using Node's built-in `node:sqlite`, in Daybreak's app data folder: `~/Library/Application Support/Daybreak/board/board.db`.
- Raw events and the decision log are kept for about six months (183 days), so a past day can be replayed (see "Past days"). Spans, cards, the trail and the saved day boards are kept forever (they are small).
- Every day, the app also writes `board/days/<date>.json` with that day's spans and cards, so routines (like the daily journal) can read it without knowing the database. It is written again on quit: the quit waits for that write, at most 2 s (`src/main/quitWait.ts`), while the rest of the app stops at once.
- **The day's board is saved too**, one row per local day in the `day_snapshots` table: the cards in their places and order (with title, label, topic, links and trail), the topics, the "Your day" spans and the day's totals, as gzipped JSON. A minute after any change, today's row is written again, and once more when the Board stops. So the last write is how the day ended, even if the app quits early. A write still due more than 5 minutes after midnight is dropped, so the next morning's moves never land in the day before. This is what "As it was" shows (see "Past days").
- **Not in the routines folder**: that folder is a git repo and this data is private.
- **Why:** markdown and run files don't work for thousands of small events a day. The built-in module needs no native build, which keeps `install:mac` simple.

### Inputs

| Input | How it reaches Daybreak | Push or poll | Needs from me |
|---|---|---|---|
| App focus | Swift helper, `NSWorkspace` notifications | Push | Nothing |
| Window titles | Swift helper, Accessibility observers | Push | Accessibility permission, turned on in Board settings |
| Away / back | Electron `powerMonitor`: lock, unlock, sleep, wake; idle time checked every 15 s | Push, plus a cheap check | Nothing |
| Git branch | `fs.watch` on `.git/HEAD` of each repo it sees (from window titles, herdr panes, and a list in settings) | Push | Nothing |
| herdr | `events.subscribe` on herdr's socket: agent status changes, which workspace, tab and pane has focus, tab renames, and panes or tabs opening and closing. A snapshot on start (and after a reconnect) fills in the current state. For the Herdr desktop app: `hc events`, plus `herdr-app ls` and `herdr-app status` | Push | Nothing |
| Chrome | A small extension that sends tab changes to a local endpoint (`127.0.0.1`, with a token) | Push | Load the extension once |
| GitHub | `gh api graphql`: three searches (my open PRs, reviews asked of me, my PRs closed today) plus the PRs on cards; no notifications | Poll every 3 min while active | Nothing (`gh` is logged in) |
| Slack | `claude -p` with Haiku and only the Slack search tool (plus the thread and channel readers while open cards have Slack threads) | Poll every 5 min while active, plus once when I come back | The Slack tools in Claude Code (`slackToolPrefixes`: the Slack plugin and the claude.ai connector by default) |
| Jira | `claude -p` with Haiku and the Atlassian MCP: issues assigned to me that changed (all open ones on the first poll of the day), and the tickets on the board's cards | Poll every 15 min while active | The Atlassian tools in Claude Code (`jiraToolPrefixes`: a server added as `atlassian`, the Atlassian plugin and the claude.ai connector by default) |
| Journal goals | `fs.watch` on the month folder of today's daily note (a Markdown file); reads the `# Daily Goals` section | Push | A daily notes folder (`journalFolder`) |
| Claude sessions | `fs.watch` on the transcript of each Claude Code session in a herdr pane (`~/.claude/projects/…/<id>.jsonl`), read only | Push | Nothing |
| IDE projects | `fs.watch` on Android Studio's and the other JetBrains IDEs' `recentProjects.xml`, read only: which projects are open, and their repo and branch | Push | Nothing |
| Calendar | The Swift helper in its calendar mode, through EventKit: today's events from the accounts in the Calendar app, read only | Push (on calendar changes, and every 5 min) | Allow Daybreak full calendar access once |

- **(hard) No Claude Code hooks of Daybreak's own.** herdr already reports each agent's status (`working`, `blocked`, `done`, `idle`) through its own Claude integration, and pushes the changes. Adding Daybreak hooks would mean editing my global `~/.claude/settings.json`, which every Claude session uses. Agents that run outside herdr are not seen. That is a fair trade for now. (The Herdr app is the one exception: an optional hook in `extras/herdr-app/` tells it which session runs in which pane.)
- **(hard) The Swift helper is a separate program** that Daybreak starts and reads JSON lines from (one event per line). Node can't receive these macOS events without a native add-on, and an add-on can crash the whole app. If the helper crashes, Daybreak restarts it.
- **Window titles stay off until I turn them on**, because they need the Accessibility permission. App focus works without it.
- **Polls run only while I'm active.** No Slack, GitHub or Jira checks while I'm away, locked or asleep. One catch-up poll runs when I come back, if the last one is older than the interval.
- **Poll runs have their own slot**, one at a time, apart from the routine queue, so they never hold up a routine. They stop when the usage limit is hit, like the queue does.

### Away and active

- **Away** starts at once on lock or sleep, or after 5 minutes with no keyboard or mouse input.
- **Except in a meeting.** No input while a calendar meeting is on is not away: I'm sitting in the meeting. That time goes to the meeting's card. Lock and sleep are still away. See "Meetings".
- **Back** is unlock, wake, or input after being idle. Each one only ends its own kind of away: wake ends sleep (and idle), but not a lock, so waking the Mac on the lock screen keeps me away until I unlock.
- Away time is a span of its own (hatched on the ribbon), and doesn't count toward any task.

### Timeline (the history)

- A **context** is what I'm on: the app, plus whatever is known (repo and branch, herdr tab, Chrome tab, window title).
- **When the terminal has focus, the herdr part of the context is the focused workspace, tab and pane.** The pane gives the folder, the branch and the agent in it. So switching herdr tabs counts as switching what I'm on, even though the app stays the same. The terminal is Ghostty when the `herdrBackend` setting is `tui`, and the Herdr desktop app when it is `app`. With `app`, Ghostty is just another app.
- A span starts when the context changes and ends when the next one starts.
- **(hard) Switches shorter than 30 s are folded into the span around them**, so a quick look at Slack doesn't split a task. The **Focused** lane uses a longer bar: 90 s on something new before it moves. Both numbers are in settings.
- Each span is linked to at most one card (or "Not linked").
- **Agent time** is stored apart from my time: a span of an agent working on a card. The ribbon shows it as the thin strip, and the detail pane shows it as "Claude, on its own".

### Cards and links

- A card has a title, a column and lane, links, a label, a colour, time today, and a trail.
- **Links** are keys that tie things to a card: ticket keys (`ABC-101`), repo + branch, PR URL, Slack thread link, Claude session, herdr pane, Chrome URL, meeting.
- **Labels** say what kind of work a card is, so I can see how long I spend on each kind: Development, Code review, Meeting, Discussion, Support, Planning, Docs, Learning, Tooling (making my own way of working better, like Daybreak, not the work itself), Admin. The list is in `src/shared/board/labels.ts`. A card has one label at most, so every minute counts under one label only. See "Labels" below.
- **(hard) Code links first, Claude second.** When an event has a key that a card already has, the event joins that card with no Claude call. Keys found in text (a ticket key in a branch name or PR title) become links. Claude only links things with no shared key.
- **Ticket keys need a known prefix**, so `UTF-8`, `COVID-19` or `GPT-4` in a title never link a card. The prefixes are the `ticketPrefixes` setting (empty by default, in Board settings), plus the ones the engine learns from Jira issue keys and from the branches I work on (git and herdr), kept across restarts. Inputs stay simple: they send every key that looks like a ticket, and the engine filters them in one place (`engine/tickets.ts`) as each event comes in.
- **Two cards that turn out to share a key are merged** by code.
- **I can merge cards myself** with `daybreak board merge <card>... --into <card>` (see `docs/command-line.md`). The `--into` card keeps its title and place; the others' links, time and history move to it, and a label or topic moves too if it has none. The Board has no Merge button yet.
- **Topics** group cards that belong to one short-lived chunk of work. A card is in one topic at most. See "Topics".
- **Card ids.** A card made by the rules or an event gets its id from the event the engine was handling when it made it, plus a count (`r-` and a hash). A card made on a timer (Focused, after 90 s) takes the last event before it. So the same events always give the same ids, and a replay of a past day (see "Past days") finds the cards that I or Claude changed. Cards that I or Claude make get a random id, and the decision log keeps it.

### Lanes and moves (rules)

- **Focused:** the card linked to my current context, after 90 s. Only one. When I switch, the old card moves to Waiting for me ("Paused 14:20"). I can also move a card there myself: it becomes the focused card and the old one leaves the same way. Focused is never locked: once I've been on another card for 90 s, that card takes Focused back. After 90 s on something with no card, Focused is empty. A card that leaves Focused has no place lock.
- **(hard) A paused card of mine goes to "Waiting for me"**, not a lane of its own. The ball is in my court. That saves a lane.
- **Agents working:** a herdr agent linked to the card has status `working`.
- **Waiting for me:** an agent is `blocked` (asked a question) or has finished since I last looked at its tab; a review was asked of me; CI failed on my PR; my paused work.
- **Waiting on others:** my open PR waits for review with nothing for me to do; Claude decides that a Slack thread waits on someone else.
- **Ongoing:** work that never really ends, like improving the Board. Only I or Claude put a card there, and that makes Ongoing its home: when I stop focusing on it or its agent stops, it goes back to Ongoing instead of Waiting for me, and facts (a merged PR, a closed ticket) don't move it at all. I mark it done when I see no more work on it soon.
- **Parked:** work set aside until something changes or I have time. It stays there until something happens: I work on it (focus takes it to Focused, and from there it goes to Waiting for me), its agent starts, or Claude sees it needs me again. Putting a card in Ongoing or Parked myself doesn't lock its place, so focus and Claude can still take it out.
- **Done:** a linked PR was merged or closed, my review of a linked PR is in, a linked ticket went to a done status, or I marked it done. Done shows today's cards only.
- **Today:** goals from today's journal note, new asks, and cards I haven't started. Unfinished cards from yesterday stay.

### New asks (Slack and others)

- **(hard) New asks go into Today with a dashed border** and **Keep / Not mine / Already done** buttons, not straight onto the board as a normal card, and not into a separate Inbox column. Claude decides what is an ask, and it will make mistakes. This keeps them visible without trusting them. "Not mine" takes the card away; "Already done" moves it to Done, so the trail says which it was.
- **Claude decides what is an ask.** An ask is a message reasonably likely to give me something to do: in a DM with just me, a mention of me or of a Slack group I'm in, or a request to a channel or group DM I'm in. Code doesn't filter these; Claude gets the facts for each message (where it was, whether it mentions me or my group, whether I wrote after it). A quick question I can answer on the spot with a yes, a no or a few words ("Should we have the call at 16?") is not an ask: only a message that gives me something to do (a review, a fix, a question I need to look into) gets a card. It is told to think about why the message was sent: a PR link, or a request to no one by name, in a group DM I'm in is there for one of us to act on, so it is an ask unless someone else clearly took it. For new asks a false alarm is better than a missed ask, so a close call makes a card. For group DMs it also gets how many people are in it (the Slack poll counts the participants Slack lists). @here, @channel and @everyone don't count as a mention of me. A dismissed thread never comes back.
- **Claude decides when an ask is settled, from the whole conversation.** Each Slack poll also reads, in full, the threads of open cards (the newest 10, none older than 3 days), so a conclusion reached without me shows up too. For a DM with no thread, it reads the DM from the ask on. Claude sees each ask's messages by anyone, oldest first, and marks it Done only when the conversation clearly reached a conclusion, by me or by others. A reply of mine alone doesn't close it. Claude may mark any card Done. Any card leaving for Done stops being an ask.
- **Claude merges cards that are the same work, of any kind.** An ask, a PR or review, a goal, a meeting, a session or a ticket card can merge, any number of them, for example a Slack ask about PR #338 into the "Review: …" card for #338, so the PR closes it. Code doesn't do this by rule; only locks and dismissals limit it. It never merges cards with different pull requests: those go in one topic instead (see "Topics"). Claude sees the whole board: every open card, then done and dismissed cards, newest first, up to 300 in all (open cards are never dropped; closed ones are kept short). It can merge a late ask into finished work (the card stays Done), but can't move a done card. Dismissed cards are shown so it doesn't make them again, and it can't change them.
- Notes I send to myself become cards I already own (no Keep needed), same as the daily journal's rule.

### The reasoner

- One `claude -p` run with **Sonnet**, read-only, no tools. It gets the board (cards and their links), the new events since its last run (grouped and shortened), and recent spans that aren't linked.
- It returns a list of changes as JSON: `create`, `rename`, `link`, `unlink`, `move`, `done`, `merge`, `dismiss`, `label`, and for topics `createTopic`, `renameTopic`, `closeTopic`, `setTopic` and `goalToTopic`. Each change has a reason. The app checks them with zod and applies them. It never gets to rewrite the board. `link` can give a card keys and timeline stretches (moving time that was on another card); `unlink` can take keys off, and stretches too, which then are on no card (time with a bot or a notification that is no card's work). It is told that a shared word is not a match: time in a generic place (a bot's DM like "incident", the Slack inbox, a channel for a whole area) goes to a card only when something specific ties it to that work (the same ticket, PR, thread, document or incident number), else it stays on no card.
- **A list is applied as a whole.** Link removals go first, then the rest in Claude's order. Each change still passes the guards one by one: my locks, meeting keys only on the meeting's card, no Done while another PR is open, only keys it was shown. The rule that merges two open cards sharing a key waits until the whole list is in, then runs once. So Claude can split a card (take a PR and its messages off it, and make a card with them) in any order without the board joining them back halfway. A key Claude takes off a card may go on the card it makes in the same answer, even if it wasn't in the latest events.
- **Ask AI.** In a card's details I can ask for a change in my own words, like "split the analytics review into its own card, waiting for me, and mark this one done". The same run gets the whole board, as usual, plus my last hour of events and activity (and the day's latest pane list, which only comes when it changes), so I can ask about what I was doing, and my request and which card it is about. Links in my request (a Slack message, a PR, a Jira link) bring what the Board knows about them from any time, up to their latest 20 events, and the AI may link them even if no input ever reported them: "make a card for this Slack message" works for a message from this morning. It is told to do only that. It answers with its changes and a sentence for me. The app shows them as a plan, one plain line per change ("Take PR #512 off …"); nothing changes yet. **Apply** runs the whole plan in one database transaction, with link removals first and merges held to the end, as above. If any step is refused (a guard, a card gone since), nothing changes, and the panel says which step it was and why. Changes are made as the AI's (with "(you asked)" after each reason), so they go in the decision log and a replay makes them again, and they lock nothing. **My locks don't stop them:** I asked for the plan and applied it, and my locks are there to keep the AI from undoing my edits on its own, not from doing what I ask (renaming a card I named, say). The same goes for a closed topic and for dismissing a card that is not an ask. The log marks these decisions `asked`, so a replay lets them past the locks too. A plan can be applied once, and only the latest 5 are kept. These runs show as "Ask AI" in AI use.
- **Where a new Claude session would go.** A card with no Claude session open in herdr has a **New Claude session** button in its details. To make that button quick, each background run is also given the herdr layout (workspaces, tabs, and each pane's folder, branch and name) and up to 15 open cards that have no spot yet, or whose spot no longer fits (its workspace, tab or folder is gone). It answers with a spot for each in `places`: a workspace, a tab to open beside (only when the card is clearly the same work) or a new tab, and a folder already used in that workspace. Spots are kept in memory only and checked against what is open each time they are used.
- **The button.** It opens where the card's spot says: a new pane beside the tab's focused pane, or a new tab named after the card. It brings that tab up in Ghostty at once, so I see it while Claude starts (a few seconds). It starts Claude there and types the card into Claude's input as soon as Claude shows it (herdr only says Claude is ready about 3 seconds later; then it checks the text is there, and types it again if not), without sending it: its title, column, topic and label, and its links (PRs, tickets with their Jira address, Slack messages with who wrote what, branches, earlier Claude sessions). Then it focuses the pane and links the card to the new pane and session. If the card has no spot that fits, a quick run with **Haiku** picks one first. That takes about 3 seconds, against about 20 for a background-sized batch. These runs show as "place" in AI use. With the Herdr app (`herdrBackend` is `app`), it brings up the Herdr app instead, and the card goes in as Claude's first message, so Claude starts on it at once. The session id comes from the terminal's `claude.session` label in `hc`, read only while Claude runs there; after a minute without it, the card links to the pane only.
- **When it runs:** at once for a new GitHub PR or Jira ticket; 2 minutes after a new Slack message or a new Claude session; 30 s into a context with a key no card has; after an unlinked context lasted over 5 minutes; at most 20 runs an hour; never while away.
- **(hard) Your edits win.** When I move, rename, label a card or set its topic by hand, that field is locked. Links are never locked: I can add and remove them, and so can the rules and the AI, and a card with links I edited can still be merged. A lock on links froze every link of the card and blocked merges, which did more harm than good. A topic I rename, close or open again is locked the same way. Rules and the reasoner can't change it. A terminal event (PR merged, ticket done) can still move the card to Done, because that is a fact, not a guess. Moving the card again myself replaces the lock. The one exception is Focused, which follows what I'm on, so moving a card there doesn't lock it.
- **A place I choose holds for what was known then.** My move says where the card belongs given what the Board knew at that moment. It holds until news about the card comes in (an event with one of its links, like a PR change or a Slack reply, or time spent on it: me on it, or an agent), or for 2 hours, whichever comes first. After that, rules and Claude can move it again. Claude is still told how long ago I put the card there (`placedByYou`), as one more thing to weigh. Once someone else moves the card, that is gone.

### Privacy

- An ignore list of apps (by default: password managers, Messages, WhatsApp, FaceTime) and title patterns. The patterns are regular expressions, case-insensitive, compiled in one place (`src/main/board/ignore.ts`) for the Mac input, the Chrome input and the engine; a broken one ignores nothing. Ignored apps show as "Private" with time only, no title, and never reach Claude.
- Chrome incognito windows are never reported.
- Pause tracking stops all inputs until I resume, and the pause time is a span of its own.
- The reasoner gets titles only from apps that aren't ignored, and never full URLs outside work domains (GitHub, Atlassian, Slack, Google Docs). Other URLs are cut down to the site name.

### Settings

- A Board section in Settings: turn the Board on or off, window titles (asks for permission), repos to watch, private session repos, ticket prefixes, the ignore list, work apps, away after, the journal folder, the Slack and Jira tool names, poll intervals, the two time bars (30 s / 90 s), the Slack groups I'm in (their `S…` ids, so a mention of my team can become an ask), and the Chrome extension port and token.
- The Board is **on** by default. Window titles and Chrome stay off until I set them up.

### Testing

- Tests drive the Board with fake event streams and the existing fake `claude`, and check the board and the timeline that come out. No real helper, herdr, Slack or GitHub in tests.
- Browser mode gets demo data for the Board, so an agent can see and click it.

## Not built

- Claude Code hooks of Daybreak's own (see above).
- Live Slack events (Socket Mode). This needs an admin-approved Slack app. The poller can be swapped out later; the rest stays the same.
- An Android Studio plugin. The branch comes from `.git/HEAD`, and the project and file come from the window title.

## Code map

| Folder | What lives there |
|---|---|
| `src/shared/board/` | The contracts, as zod schemas and types: events and link keys (`events.ts`, `keys.ts`), context, spans, cards, trail, input status and the snapshot (`model.ts`), settings (`settings.ts`), the reasoner's changes (`changes.ts`), and the `board:` IPC channels plus `boardApi()` (`ipc.ts`). |
| `src/main/board/` | `createBoard()` (`index.ts`), the `Collector`, `Engine`, `Activity` and `Clock` types (`types.ts`), away and back (`activity.ts`), today's calendar and which events count as meetings (`agenda.ts`), the snapshot (`snapshot.ts`), and the IPC handlers (`ipc.ts`). |
| `src/main/board/store/` | The SQLite store (`node:sqlite`) in `<userData>/board/board.db`, its migrations, and the `days/<date>.json` export. |
| `src/main/board/collectors/` | One folder per input, and the one list of them (`index.ts`). `claude/` reads Claude Code transcripts (`transcript.ts`), and its `registry.ts` is how the herdr input tells it which sessions run in panes. `ide/` reads the open projects of Android Studio and the other JetBrains IDEs (`projects.ts` parses `recentProjects.xml`). |
| `extensions/chrome/` | The Daybreak Board Chrome extension, which feeds the `chrome` input. |
| `native/activity-helper/` | The Swift helper for app focus and window titles (see "Mac input"). |
| `src/main/board/engine/` | The engine: what I'm on (`context.ts`), spans (`timeline.ts`), the linker (`cards.ts`), Focused (`focus.ts`), the rules (`rules.ts`), journal goals (`goals.ts`) and the reasoner (`reasoner.ts`), put together in `engine.ts`. |
| `src/main/board/history/` | Past days: the replay (`replay.ts`, with its clock in `replayClock.ts`), how logged decisions find their card (`apply.ts`), my card changes for both live and replay (`yours.ts`), topic changes for me, Claude and the replay (`topics.ts`), and the saved day board (`dayRecord.ts`). |
| `src/main/board/analytics/` | The Analytics tab's numbers: the adding up, as one pure function over plain lists (`aggregate.ts`), and reading those lists from the store (`source.ts`). |
| `src/main/board/demo/` | The browser-mode demo Board. |
| `src/renderer/features/board/` | The Board screen. `events/` is the Board events window. |
| `src/renderer/features/analytics/` | The Analytics tab and the Day / Analytics tabs. |
| `src/main/board/inspectorWindow.ts` | The Board events window in the app: one at most, and it keeps its size and place (`events-window.json` in the Board's folder). |

The Board touches the rest of the app in a few places only: `createBoard` in `src/main/wiring.ts`, its data folder and `powerMonitor` in `src/main/index.ts`, the spread of its channels in `src/shared/ipc.ts`, the rail item, route and screen in the renderer, and its folder in browser mode (`src/server/`).

### Inputs (collectors)

An input only reports what it sees. It never reasons.

```ts
interface Collector {
  readonly id: string // short and stable, e.g. 'herdr'
  readonly label: string // for the sidebar
  readonly mode: 'push' | 'poll'
  start(ctx: CollectorContext): void | Promise<void> // may throw: it shows as 'error'
  stop(): void
  status(): CollectorStatus
}

interface CollectorContext {
  emit(event: BoardEventInput): void // stored once per id, then handed to the engine
  activity: Activity // active / away / paused, with onChange()
  settings(): BoardSettings
  onSettingsChange(listener): () => void
  updateSettings(patch): BoardSettings // e.g. a token the input made; listeners run as for a change on the page
  statusChanged(): void // so the sidebar updates
  log: Logger
  clock: Clock
}
```

To add an input:

1. Make `src/main/board/collectors/<name>/index.ts` that exports a `CollectorFactory` (`(env) => Collector`). `env` gives the Board's data folder and where the app's files are.
2. Add one line to `collectorFactories` in `src/main/board/collectors/index.ts`.
3. Give events a stable `id` when you can (a GitHub notification id), so a repeat is stored once. Put link keys in `keys`, made with `linkKey` from `src/shared/board/keys.ts`.
4. Pollers poll only while `ctx.activity.state` is `active`, and run one catch-up poll when it turns `active` again.

The Board drops events while tracking is paused or turned off (but keeps `power` events), so an input that keeps running by mistake does no harm.

### Chrome input

The `chrome` input (`collectors/chrome/`) is a small HTTP server on `127.0.0.1`, port 47613 by default (`chromePort` in settings). The Daybreak Board extension (`extensions/chrome/`, plain JavaScript, loaded unpacked) calls it.

- **The extension** listens for tab switches, window focus, and URL or title changes. It waits 300 ms for the burst to settle, then sends the active tab of the focused normal window as a `ChromeTab` to `POST /tab`. It skips a tab it already sent. Every minute it also checks in: with the current tab if a Chrome window is focused, else with `POST /check`. Daybreak forgets the extension when it restarts and hears nothing while I stay on one tab, so this is how it learns again that Chrome is there. Daybreak only passes on a tab that differs from the last one. If Daybreak isn't running, the request fails quietly and the next change sends the latest tab. Its options page saves the token and port, and checks them with `POST /check`.
- **Incognito:** the manifest says `"incognito": "not_allowed"`, so the extension can't even see incognito windows, and it drops any incognito tab as well.
- **The token:** on its first start the input makes a random token and saves it as `chromeToken`, through `ctx.updateSettings`. Every request must send it in `X-Daybreak-Token` (compared in constant time). Requests with a web page `Origin` are refused, so only the extension gets in.
- **The event:** `chrome/tab`, with the tab as payload. Keys: `url:` (without the `#fragment`), `pr:` for any page of a GitHub pull request (cut to `https://github.com/<org>/<repo>/pull/<n>`), and `ticket:` keys in the URL and title. A tab whose title matches an ignore pattern (case-insensitive, like everywhere else) is cut to its site, with an empty title and no keys.
- **Status:** `live` for 12 minutes after the last good request. After that, `off` ("it is closed, or the extension is off"): it worked before, so it doesn't need setting up. Before the first request since Daybreak started, it waits 6 minutes ("waiting for it to check in"), long enough for a check-in from an older copy of the extension that checks in every 5 minutes. Only then does it say `needs-setup` ("Load the Daybreak Board extension in Chrome"). If the port is taken (say a second copy of Daybreak runs), it shows `error` and tries again every minute.

### The engine

The timeline, the rules and the reasoner plug in here:

```ts
type EngineFactory = (ctx: EngineContext) => Engine

interface Engine {
  handle(events: BoardEvent[]): void | Promise<void> // each new batch, one at a time, in order
  focused(cardId: string, who?: 'you' | 'claude'): void // a card moved to Focused: the old one moves out at once
  hurry(untilMs: number): void // I asked for fresh data: the reasoner runs as soon as it may
  // optional: ask / applyAsk (changes in my own words), inspect (the Board events window), panes
  stop(): void
}

interface EngineContext {
  store: BoardStore
  activity: Activity
  settings(): BoardSettings
  onSettingsChange(listener): () => void
  changed(): void // pushes a new snapshot (at most every 500 ms)
  log: Logger
  clock: Clock
}
```

`boardEngine(options)` in `src/main/board/engine/index.ts` makes the engine; `defaultEngine` is the same without the reasoner (browser mode, the demo). The app passes `boardEngine({ reasoner: { polls }, herdrBackend })` in `src/main/index.ts`. Without `herdrBackend`, the engine takes herdr to run in Ghostty. The engine writes through the store: spans with `insertSpan` / `updateSpan` / `closeSpan`, and cards with `createCard`, `moveCard`, `renameCard`, `addLinks`, `mergeCards` and so on. Each card change takes a `ChangeBy` (`actor`, `reason`, `eventIds`, `fact`) that goes into the trail. A change by `rules`, `event` or `claude` to a field I locked comes back as `{ ok: false, refused: 'locked' }`, not an error. `fact: true` lets a terminal event move a locked card to Done. The engine stores the reasoner's last run with `store.setMeta(REASONER_RUN_KEY, run)`.

The snapshot's "now" is the open span of mine (`end: null`, not `agent`), so the timeline only needs to keep one open.

### How the engine works

Everything but the reasoner is code, runs at once and writes in one transaction per batch.

**For each event, in order:**

1. **Fold.** If I switched to something and stayed on it for `foldSeconds` by this event's time, that switch now becomes a span (it starts when I switched).
2. **Context.** The tracker keeps the latest frontmost app, its window title, the focused herdr pane, the Chrome tab and each repo's branch. The herdr pane only counts while the terminal is in front, and the Chrome tab only while Chrome is (`CHROME_BUNDLE_IDS`). The terminal is Ghostty (`TERMINAL_BUNDLE_IDS`) when `herdrBackend` is `tui`, and the Herdr desktop app (`HERDR_APP_BUNDLE_IDS`) when it is `app`. The engine gets the setting through its `herdrBackend` option and reads it each time, so a change counts from the next event. For an IDE (Android Studio, IntelliJ) the repo is the open project the window is: the one whose folder, folder name or project name the title shows, else the one brought to the front last, and the only one if just one is open. For other apps, and an IDE with no open project known, the repo is the one named in the window title. The work apps (Slack, Teams, Outlook, Daybreak) never have a repo: their titles name channels and people, which may share a repo's name. A branch that changes while some other app is in front says nothing about that app either: agents switch branches in the background all the time. System apps that mean no work (`SYSTEM_BUNDLE_IDS`: Universal Control, the login window, the screen saver, password prompts, Notification Center, Control Center, Spotlight, the Dock, Stage Manager) never change it: while one is in front, what I was on goes on, and a lock or sleep is away through the power events. An ignored app, a window marked private, a title that matches an ignore pattern, or a Chrome tab sent with no title is "Private": the span keeps the time only.
3. **Rules.** Agents, pull requests, Jira, Slack and journal goals act on the event (see below).
4. **Timeline.** It looks at what I'm on now. Same thing as the open span: the span's label is updated in place (a new file in the IDE, a renamed tab). Something new: it waits, so a switch back within `foldSeconds` folds into the span I was on. Away waits too; paused starts at once. Inputs that report the same moment (app focus, then the herdr pane) make one span.
5. **Linking.** A new span finds its card by its keys, strongest first: branch, PR, ticket, Slack thread, meeting, herdr pane, URL. A weaker key (a pane, a URL) can't pick a card that is on another branch of the same repo. The card then gains the span's keys (branch, PR, tickets in the branch, tab, title or URL; the herdr pane only for a named tab with no branch). Default branches (`main`, `master`, `develop`…) never make or join a card. A title that names a PR by number only ("PR #364", "Pull Request #364") with no PR page open, say a local page of notes about it, goes to the one open card with a PR of that number when no key finds a card. A number says nothing about the repo, so if two open cards have a PR of that number it links to neither, and it never makes a card. **Shared checkouts:** when panes in other herdr tabs use the same repo folder (say the main clone, opened in many tabs), its branch is the same in all of them, so it says nothing about the work in one tab. Then the branch (and tickets in it) are left out of that pane's keys, for my time and for its agent, and the tab links instead (a named tab's pane key). A folder only one tab uses (a worktree) keeps its branch as the strong key.

**After each batch, and on its own timer:**

- **Focused.** Once I've been on one card for `focusSeconds`, it moves to Focused, and the card that was there goes to Waiting for me ("Paused 14:20"), or back to Agents working if its agent still works. Being on something with no card for `focusSeconds` (Slack, a page with no PR) empties Focused the same way ("Paused 14:20: you've been in Slack"), so Focused never shows a task I'm not doing. Away and paused time leave it as it is, unless I come back after an hour or more, or on a new day: then Focused empties ("Paused 09:07: you were away"), since what I was on before is not what I come back to. Being on a card that is done empties Focused too, unless what I'm on is a pull request page that card doesn't have (a ticket in its title tied it to finished work): then that PR is new work and gets its own card. Time in the Board's own windows leaves it as it is too (Daybreak itself): looking at the Board is not work. Nothing moves while I haven't touched the keyboard or mouse for a minute, since the Mac only says I'm away after `awayMinutes` and then dates it back; Focus waits for my next input instead. Being on a PR page or thread I dismissed counts as having no card: no card is made for it again. When I move a card to Focused myself, the engine (not the page) moves the one there out ("Paused 14:20: you moved "Doc" to Focused"), and what I'm on has to last `focusSeconds` again before it takes Focused back. If what I'm on has strong keys but no card yet, the card is made at that moment, titled from the tab, the PR title or the branch. A card made from the page of someone else's pull request is titled "Review: …" (the page title names the author; my GitHub login comes from my own PRs).
- **A card made later** (from a PR, an agent) that has the open span's keys takes the span.
- **Short stretches.** A stretch of 5 minutes or less with no card takes the card of a stretch within 5 minutes of it in the same place: the same app with the same window title, herdr pane or Chrome page (say a minute in a file, a look at Discord, then 20 minutes on the same file). Only the app is not enough, and the Board's own windows never count.
- **The reasoner's triggers** (see below).
- **The timer** wakes the engine when the next of these is due, at least 1 s after the last time. Focused and the unlinked check only count while I'm active, so a lock while a switch is still folding doesn't keep waking it; the power event that brings me back runs a check at once.

**The rules:**

- **Agents.** `working` opens an agent span for the pane and moves its card to Agents working (a new branch or named tab gets a card). An agent whose keys find no card, but whose tab is named after one open card, joins that card: the same title, or its start when herdr cut the name short with "…" (at least 20 letters left). This is how a tab opened from a card, by "New Claude session" or by hand, finds its card before the session's own keys are known. It only counts for the pane's first agent: a later session in the same pane is new work, whatever the tab is called. When an agent stops, the card its working time went to gains its Claude session if it lacks it: a Claude started with a prompt is working before its pane says which session it is. `blocked` moves it to Waiting for me. `done` or `idle` after working moves it to Waiting for me, unless I'm looking at that pane. Closing the pane later moves it to Waiting for me too, even if its agent had already stopped. A card that I'm focused on stays focused. Pausing ends the agent spans, as nothing is known about agents while paused. Sleep ends them too: herdr still says "working" while the Mac sleeps, and its short dark wakes send status changes, but nothing runs. On wake, agents still working get a new span from then.
- **Pull requests.** Mine: Waiting on others while it waits for review, Waiting for me when CI fails, changes are asked, or it is approved. Merged or closed: Done, as a fact ("was merged" or "was closed without merging"), but only for a card linked by the PR or its branch. A card linked to it only by a ticket follows its lane moves but isn't closed and doesn't take the PR's link, since a ticket often has several PRs. Someone else's PR only ever touches the card linked by its own `pr:` key (its review card, made with only that key), never my own card on the same ticket or branch: a review asked of me puts it in Waiting for me, my review being in (it is no longer asked of me) or the PR being merged or closed moves it to Done, as a fact, and a review asked of me again brings it back to Waiting for me (unless I placed it myself). My PR joins the card of its branch or ticket. **A PR card I dismissed stays dismissed:** new pushes, CI runs or review comments don't make it again. Only a review asked of me again (an event since the dismissal said it was not asked of me, and now it is) makes a new review card. My own PR's card never comes back. **A card with several PRs stays open until all of them are:** when one is merged or closed (or my review is in) but another PR on the card is still open, the card doesn't move to Done.
- **Claude sessions.** A session that edits nothing (a review, a question) has no branch to find its card by. If its title or first message names a PR or ticket that exactly one open card has ("check PR https://github.com/…/pull/512"), the session is linked to that card. Later messages don't count, as they wander. A session already on a card stays there, because linking it to a second card would merge the two.
- **Jira.** A ticket that goes to a done status moves its cards to Done, as a fact.
- **Slack.** A note to myself becomes a card in Today that I already own. A reply from someone else in a thread that waits on others moves it back to me.
- **Journal goals.** A goal with points under it (indented bullets) is a topic, not a card: see "Topics". The rest of this rule is about one-line goals. One card per goal text, kept while the text stays the same (also into the next day). `[x]` makes it done. A goal I remove takes its card with it, unless I already touched the card; adding it back makes a new card. A goal card I dismissed isn't made again while the goal stays. **A goal joins its work:** when its text has a ticket key that one open card has, or shares at least 3 words (and at least half of its own) with one card's title, the goal uses that card instead of making its own (the trail says "Joined the goal …"). A goal card made before its work had a card joins it once that card appears, as long as I haven't touched the goal card. A goal whose card was merged follows it to the card it went into, so it is not made again. A goal that joined other work never dismisses that card when I remove the goal. On start, the engine reads today's newest goals event again, since the input sends it only on change.
- **Dismissed.** A dismissed card's pull request or Slack thread doesn't make a card again (from the rules, from Focused or from the reasoner). A branch, ticket or session can carry new work later, so they don't count. Claude is told that a dismissed card only means that ask wasn't mine: a later message that asks something new of me about the same work (say someone sends me the PR for the work I said wasn't mine) is a new ask and gets its own card.
- **Merges.** When a card gains a ticket, branch, PR, Slack or meeting key that another open card has, the two become one: the card I renamed wins, then the focused one, then the older. The card that stays keeps its label, or takes the other's when it has none.
- Every move writes a trail entry with a plain reason and the event ids. A move to where the card already is writes nothing.

**The reasoner** runs `claude -p` with Sonnet from `<board>/reasoner/`, with no tools: no built-in tool is loaded (`--tools ""`), no MCP server (`--strict-mcp-config`), and the guard allows none. It runs with `--permission-mode dontAsk` and is not saved as a Claude session. Each run logs its time, tokens and cost.

- **When.** 2 minutes after a Slack message (not a note to myself), at once for a PR or Jira ticket seen for the first time, 30 s after I settle on something with a key no card has yet (a PR page, a ticket, a branch, a session: it may be what an ask or another card is about, which only Claude can tell), and when my open span has had no card for 5 minutes (not for the Board's own windows, and not while I haven't touched the Mac for a minute). At most 20 runs an hour (kept across restarts). A restart loses nothing: the Board saves how far into the event log the last run read and when the next run is due, so after a restart Claude still gets every event stored since, and a run that was due still runs. Never while away or paused. It shares the polls' slot, so it never runs at the same time as a Slack or Jira poll, and it waits while the usage limit is hit (the routine queue's or the polls').
- **What it gets.** All the Board knows, in a compact form. The whole board (open cards first, then done and dismissed ones, with short ids `c1`, `c2`…, their place, links, label and locks; journal goals marked `goal`, saying whether the goal is in today's note or only in an earlier day's, with the points I wrote under it; an ask with its conversation (the latest 20 messages), and any other card with Slack links with its latest 3 messages, so a message seen in an earlier run still tells Claude the work is finished). The Slack, GitHub and Jira events since its last run in full (one line per message, the latest state per PR and ticket). Every other event since its last run as one short line each (`activity`): the app and window in front, Chrome tabs, herdr panes and agents, git branches, Claude sessions, IDE projects, journal goals, away and back. Each herdr pane shows its tab name, the name I gave the pane in herdr, and the key of the Claude session in it, so Claude can tie a pane to a card by linking that session. Things that only matter as their latest state (an agent's status, the pane list, the helper) are one line with their number of changes; the same tab or window again, a Chrome window next to its own tab, and moving around one page are left out. Today's whole timeline (`timeline`): my stretches, my agents' and away, with the card each is on, close stretches of the same thing joined and switches under 15 s left out, so it can link time and move time that is on the wrong card. What I'm on now (`current`), with its keys and card. Today's calendar (`agenda`): time, title, meeting key, organiser, number of people and the kind of online link, never notes or bodies; all-day, cancelled, declined and private events left out, free and tentative ones marked, at most 20 (past ones drop first). It can't link a meeting's key to any card but the meeting's own (one with no other keys, and no other meeting: a weekly meeting gets a new card each time): the app drops it, so a meeting's prep or the work it discusses stays work and meeting time stays meeting time. Caps: 300 cards, 400 activity lines and 200 timeline entries, newest kept. Each run logs the prompt's size; on a busy real day it is about 14k tokens after an hour and about 29k at most. Private apps and spans, time in the Board's own windows, titles and messages that match an ignore pattern are left out everywhere, and URLs outside work sites are cut to the site name.
- **Topics in the prompt.** `topics` lists the open topics, and those closed in the last 7 days (marked `closed`), with short ids `t1`, `t2`…, their cards, any locks, and for a goal topic the goal's points. Each card says its `topic`. A card with tickets shows `ticketParents`: the Jira parent (epic) of each ticket, from the latest stored Jira event, and Jira events show `parent` too.
- **What it may do.** Make asks in Today (each with the Slack thread it was shown, and not for a thread I dismissed), mark asks Done, rename, label, link keys and spans (also moving a span that is on the wrong card), merge any cards that are the same work (also into cards done today), move any card, open or done, to any column or lane (Focused too, which moves the card there before out, as when I do it), mark any card Done, merge, and dismiss asks. Code still moves cards on facts; Claude fixes a card that is clearly in the wrong place, like one left in Agents working with no agent, or finished work no fact closes, like a release. New cards still start in Today, Waiting for me or Waiting on others. For topics: make one (and put cards in it), rename or close one, put a card in a topic or take it out, and turn a goal card into a topic (see "Topics"). It is told that two cards with the same title, or one title the start of the other, are the same work and should be merged, and never to merge cards that have different pull requests (each PR keeps its own card, so it closes when its own PR does) but to put them in one topic instead. It may only add keys it was shown. Each change goes through the store as `claude`, so my locks win; an answer that doesn't pass zod is logged and dropped. Each run is stored under `REASONER_RUN_KEY`.

**Restarts.** The engine notes the time every 30 s. On start it reads the events of the last 12 hours again (the newest 10,000 at most) to know the app, pane and branches. Spans left open more than 2 minutes before that are ended at the last noted time; after a quick restart they go on.

### Away and back

`ActivityState` uses Electron's `powerMonitor` (lock, unlock, sleep, wake) and checks the idle time every 15 s against `awayMinutes`. Each change is stored as a `power` event (`active`, `away` or `paused`, with a `reason`). A minute with no input is stored too, as `idle` (at the last input) and `input` (when it comes again): not away, but a replay needs it. It also reads today's calendar, kept by the Board as agenda events are stored: with no input during a meeting it stays `active` with the reason `meeting` and the meeting's title and key, and the engine counts that time as the meeting. Browser mode has no power events, so there only pause changes it.

### Mac input

The app focus and window title input (`collectors/mac/`) reads JSON lines from a small Swift program, `native/activity-helper/main.swift`.

- **What it prints.** A `status` line (`accessibility: true/false`) on start and when the permission changes (checked every 10 s, the only cheap check there is). An `app` line each time another app comes to the front. A `window` line when the focused window or its title changes. Title changes wait 400 ms, because Chrome and terminals change their titles all the time.
- **Flags.** `--titles` makes it read window titles; without it, titles are always null. Daybreak passes it only when window titles are on in settings. `--prompt-accessibility` shows the system prompt; Daybreak passes it only when I turn window titles on. `--calendar` runs the calendar mode instead (see "Calendar input").
- **It dies with Daybreak.** It exits when its stdin closes. If it crashes, the collector starts it again after 1, 2, 5, 15, then 60 s. A run of a minute or more resets the wait.
- **Privacy.** The collector, not the helper, applies the settings: with titles off the title is null; for an ignored app, or a title that matches an ignore pattern (case-insensitive), the title is null and `private` is true. `ticket:` keys come only from titles that are kept.
- **Status.** `live`; `needs-setup` ("Allow Accessibility for window titles") while titles are on and the permission isn't given; `error` while it waits to restart.

**Build.** `scripts/build-activity-helper.sh` runs `swiftc -O` on every `.swift` file in `native/activity-helper/` into `native/activity-helper/build/` (git ignores it). It puts `Info.plist` into the program, for the calendar usage text. It does nothing when the program is newer than its sources; `--force` builds anyway. In dev, the collector runs the script before it starts the helper, so a missing or old helper is built first.

**Packaging.** `build:mac` runs the script first. `electron-builder.yml` copies the program into the app's `Contents/Resources/` (`extraResources`). `install-mac.sh` signs it on its own (`codesign --deep` doesn't look in Resources), then signs the app, so the helper has the same signature as the app.

**The permission.** macOS gives the permission to the app that started the helper: Daybreak.app when installed, and in dev the program `npm run dev` runs from (often the terminal). Turn on window titles in Board settings, then allow Daybreak in System Settings → Privacy & Security → Accessibility. macOS ties the permission to the app's signature. `install:mac` signs with a local certificate, "Daybreak Local Signing", so every build looks like the same app and keeps the permission. Run `scripts/setup-signing.sh` once per Mac to create it. Without it, the app is signed ad-hoc, every build looks new, and you have to remove Daybreak from the list and add it again after each install. Turning it off and on doesn't help, because that keeps the old build's entry.

### Calendar input

The `calendar` input (`collectors/calendar/`) runs the same Swift helper with `--calendar`, as a second process. **Why the same program:** nothing new to build, ship or sign. **Why its own process:** the calendar has its own permission and its own status, and a slow or failing calendar never stops app tracking.

- **What it reads.** EventKit, read only, with full access (`requestFullAccessToEvents` on macOS 14 and later). So it sees every account in the Calendar app, such as a work Exchange account. It reads today's events on start, 2 s after a calendar change (`EKEventStoreChanged`), and every 5 minutes (which also catches a new day).
- **What it prints.** A `calendar-access` line (`granted`, `not-determined`, `denied`, `restricted` or `write-only`) on start and when it changes, and an `agenda` line with today's events. Each event has its time, title, all-day, "show as" (busy, free, tentative…), cancelled, my answer to the invite, organiser, number of attendees, and the kind of online link (Teams, Zoom, Meet, Webex). Never its notes, body or the link itself.
- **The event.** `calendar/agenda`, sent only when it changes. `from` says which source read it (`eventkit`), so another source (an Outlook ICS link, say) can send the same event later, and the Board keeps the latest agenda of each. Keys: the `meeting:` key of each event that counts as a meeting. A title that matches an ignore pattern is kept empty, with no organiser and no key (`private`): only its time counts.
- **Which events count as meetings.** Not all-day, not cancelled (also when Exchange only renamed it "Canceled: …"), not declined, not "show as" free, and not an invite I answered tentatively. One I haven't answered still counts, though Exchange shows it as tentative, since many invites (a daily) never get an answer.
- **Status.** `needs-setup` while macOS is asking ("answer the macOS prompt"), when access is not given or is write-only ("allow full access in System Settings → Privacy & Security → Calendars"), and when there are no calendars yet ("add your account in the Calendar app"). Else `live`, with how many meetings there are today. `error` while the helper waits to restart (same waits as the Mac input).
- **The permission.** macOS asks once, the first time the helper runs. It asks on behalf of Daybreak.app (the helper is its child), so the app's `Info.plist` has `NSCalendarsFullAccessUsageDescription` and `NSCalendarsUsageDescription` (`mac.extendInfo` in `electron-builder.yml`). The helper carries the same text in its own `Info.plist`, so dev runs from a terminal work too. Like Accessibility, it stays across builds thanks to the local signing certificate.

### Polled inputs

GitHub, Slack and Jira are polled. They share `collectors/poller/`:

- **When.** A poll runs on start, then every `pollMinutes` (read before each wait, so a new interval applies at once). Only while Activity is `active`: being away or paused stops the timer. Coming back runs one poll at once if the last one started a full interval ago or more; else the next poll runs when that interval is over, so a short lock doesn't add polls.
- **Fresh data when I look.** Opening the Board, or bringing Daybreak to the front while it shows the Board, asks every polled input to check now, unless its last check started less than 2 minutes ago (`REFRESH_MIN_AGE_MS`) or one is running. The **Refresh** button in the title bar asks all of them, whatever their last check. Both work while away (asking means I'm here) but not while tracking is paused. A check started this way resets the interval, so the next timed poll counts from it. The button spins ("Checking…") while any input is checking (`busy` in its status).
- **Claude follows quickly.** When a refresh starts a check (or with the button), the reasoner runs without its usual wait for the next 5 minutes (`REFRESH_HURRY_MS`), so a new Slack ask shows up seconds after the poll. Its limits still hold: at most 20 runs an hour, one run at a time, never during the usage limit.
- **Stopping.** Turning an input off (or the Board stopping) aborts its running poll, and a Claude poll's `claude` process is cancelled. Turning it off and on quickly is safe: the new start polls once the old poll has ended.
- **State file.** Each keeps `<board>/pollers/<id>.json` (what it has sent, and when it last polled), so a restart doesn't send the same things again. A broken file counts as empty.
- **Status.** `polling`, with "Checked 2 min ago · …" (and "Waits until you are back" while away). A poll that fails shows `error` with a short message and runs again at the next interval.
- **The poll slot.** The Slack and Jira polls run `claude -p` with Haiku, through the app's runner, one at a time, apart from the routine queue. None start while the usage limit is hit: the slot reads the routine queue's pause, and a poll that hits the limit itself stops the polls until the reset time (or 30 minutes when the CLI gives none). A skipped poll is a note in the status, not an error.
- **Each Claude run** is read-only: `--permission-mode dontAsk`, `--allowedTools` with ToolSearch and the input's own tools, the guard hook with that same list, `--tools ToolSearch` (no other built-in tool, which also keeps the prompt small), and `--no-session-persistence`, so polls never show up as Claude sessions. It starts in an empty folder (`<board>/pollers/run/`), so no project's CLAUDE.md is read. It must answer with JSON only; zod checks it, and bad entries are dropped one by one. A run that takes over 5 minutes is stopped.
- **The app link.** The inputs are made before the routine engine, so `src/main/index.ts` makes a `PollHost` and `wiring.ts` connects it: where `claude` is and the login shell's PATH, the guard, and the queue's usage-limit pause. Browser mode never connects it, so the Claude polls skip.

### GitHub input

`collectors/github/` runs one `gh api graphql` query (through an injected command runner, with the login shell's PATH) for three searches: my open PRs (`author:@me`), PRs where a review is asked of me (`user-review-requested:@me`: reviews asked of a team I'm in are left out, as they are mostly bots and org-wide teams), and my PRs closed or merged today (since my local midnight, sent as a full time with its offset, since a bare date is read as UTC).

- **Per PR:** state, draft, review decision, CI (`statusCheckRollup` of the last commit), reviewers (asked, plus those who reviewed), head branch, title and author.
- **Only on change.** It sends `github/pr` when anything in the payload but `updatedAt` changed (a comment alone changes nothing the board reads). The event id holds a hash of the payload, so a repeat is stored once.
- **PRs that leave the lists** (merged or closed on an earlier day, a review I did) are read again by node id and sent if they changed. A PR whose review was asked of me stays followed while it is open, even after I reviewed it, so its merge or close still reaches the board. A PR that is no longer open is forgotten after that last read.
- **PRs on cards.** A PR linked to an open card that none of the searches finds (someone else's PR a Slack message asked me to look at, or one Claude linked from a Chrome tab) is read by its URL each poll, up to 50, and followed while the card is open. So its merge reaches the board and ends the card ("Done: PR #343 was merged"), even though GitHub never asked me for a review.
- **Keys:** `pr:`, `ticket:` keys in the title and branch, and `branch:` when the repo is one of `watchedRepos` (found by reading its `.git/config`, no git process; a leading `~` is fine).
- **No cards for old PRs.** A PR not updated in the last 30 days (`PR_MAX_AGE_MS`) gets no new card, mine or a review: it is old news, not today's work. A card it already has still follows it.
- It doesn't use GitHub notifications; the three searches and the PRs on cards cover what the board needs. Each query takes a few seconds and only reads.

### Slack input

`collectors/slack/` asks Haiku, with only `slack_search_public_and_private`, for the messages since the last poll (from the start of today, less 2 minutes of overlap): messages to me in DMs and group DMs, what I wrote in them, mentions of me, my own replies in threads, notes I sent to myself, and mentions of each Slack group in `slackGroups`. It also reads in full (with `slack_read_thread`, or `slack_read_channel` for a DM) the threads of open cards, newest 10, up to 3 days old; each message read that way carries the thread's `slack:` key, and a DM message read for an ask is sent again under the ask's key. My own messages are there so Claude can tell whether an ask is settled; `isGroupDm` tells a group DM from a DM with just me, and `mentionsMyGroup` says a message mentions one of my groups (code also checks the raw text for `<@S…>`). Each comes back as a `SlackMessage`.

- **Once per message.** It sends `slack/message` once per channel and ts, and remembers them for 2 days.
- **Keys:** `slack:` with the thread root's permalink (made from the reply's permalink and `threadTs`), else the message's own, and `ticket:` keys in the text.
- **Not covered:** replies by others in a thread I'm in, unless they mention me. Search can't find "threads I'm in"; reading each thread would cost a lot more.
- **Cost.** About 10 s for a quiet 5 minutes. A first poll over a busy half day (110 messages) took about 2 minutes and 33k output tokens (about $0.03 at API prices), mostly writing the JSON out.

### Jira input

`collectors/jira/` asks Haiku, with only `getAccessibleAtlassianResources` and `searchJiraIssuesUsingJql`, for two sets of issues in one run:

- **Mine:** `assignee = currentUser() AND updated >= <last poll, less 5 minutes>`. The first poll of the day also takes the ones that aren't done (`OR statusCategory != Done`, from the start of today), so the day starts with all my open tickets, like GitHub does with my open PRs.
- **The tickets on the board:** the ticket keys on open cards (up to 50), whoever they're assigned to. Many come from PR titles and branch names. It asks about the ones it has never seen whatever their date, and about the rest only when they changed: `key in (<all>) AND (updated >= <since> OR key in (<never seen>))`. A key Jira doesn't know makes the search fail, so Haiku drops the keys the error names and searches once more.

Inputs never see the cards. This one reads only the link keys of the open cards (`openCardLinks()` in its context), to know which tickets to ask about.

- **The parent.** It also asks for each issue's `parent` field: the epic of a story or task, or the story of a sub-task, with its key, summary and type. It goes into the event, so Claude can see it (and a replay sees the same). It is only a hint for topics, never a rule: an epic can be much bigger than a topic.
- **Only on change.** It sends `jira/issue` when the summary, status, category or parent changed, not on every update. Key: `ticket:<key>`.
- **The site** (cloudId) is learned on the first poll and kept in the state file, so later polls skip that lookup.
- **A ticket Jira hasn't reported on yet** still links to Jira: its chip opens `<site>/browse/<key>`, with the site taken from another ticket Jira did report. Its status shows once Jira answers.
- **Cost.** About 10–15 s and 2k output tokens (under $0.01 at API prices).

### herdr input

The `herdr` input (`collectors/herdr/`) talks to herdr's socket directly, one JSON object per line. It finds the socket the way the herdr CLI does: `HERDR_SOCKET_PATH`, else `$XDG_CONFIG_HOME/herdr/herdr.sock`, else `~/.config/herdr/herdr.sock` (the usual one, since Daybreak starts from Finder). It only reads: `session.snapshot` and `events.subscribe`.

- **Connecting.** It takes a snapshot on its own short connection, then opens a second one for `events.subscribe` (herdr allows one subscription per connection; a second one closes it). It keeps the workspaces, tabs, panes and focus from the snapshot, then updates them from events.
- **Agent status needs a pane id.** herdr only sends `pane.agent_status_changed` for panes named in the subscription. So when a new pane appears, it subscribes again with the new list. The new connection opens before the old one closes, so nothing is missed. Repeats change nothing, because every event is checked against the state it keeps.
- **What it sends.**
  - `herdr/focus`: once on start and after each reconnect, then each time the focused pane changes (a workspace, tab or pane switch) or the focused pane moves to another folder. A switch comes as a burst of events, so it waits 150 ms and sends only the last pane.
  - `herdr/agent-status`, with `previous`. After a reconnect it also sends the changes it missed while away.
  - `herdr/tab-renamed` when a label really changes.
  - `herdr/pane-closed` for each pane that goes, also when its tab or workspace closes (each pane once). A pane moved to another workspace gets a new id; the old id is dropped without a `pane-closed`.
  - `herdr/panes` with every pane, on start, after each reconnect and when a pane opens. The engine needs it to know that a checkout is shared by several tabs. Without it, it only knows the panes that sent something, so after a restart one tab on the main clone looks like the only one, and its branch's card takes the time.
- **Pane info.** `cwd` is herdr's `foreground_cwd`, else `cwd`. The repo is the nearest folder above it with a `.git` (a folder, or a worktree's `.git` file), looked up once per folder. The branch is read from `HEAD` each time, so it is never stale. With no agent in the pane, `agent` and `agentStatus` are null. `title` is the terminal title; `agentSessionId` is herdr's `agent_session.value`.
- **Keys.** `herdr-pane:`, `branch:` when the folder is a repo on a branch, and `ticket:` keys in the tab label and the title.
- **Repos for git.** Every pane's repo goes into a small repo list that the git input watches. The two inputs share it through their factories (one list per `CollectorEnv`), not through a global.
- **Which herdr.** The `herdrBackend` setting ("Which herdr" in Settings) picks it: `tui` (herdr in a terminal, all of the above) or `app` (the Herdr desktop app, see "The Herdr app" below). The input waits for Settings to load before it starts either one ("Waiting for settings"), so the wrong herdr never starts for a moment. The herdr commands (`src/main/terminal/herdr.ts`) follow the same setting. Both send the same `herdr/*` events, so the engine doesn't care which one runs.
- **Status.** `live` while subscribed. When herdr isn't running: `off`, "herdr isn't running", and it tries again after 1, 2, 4… s, up to a minute. Other failures show as `error` with the reason, and retry the same way.

#### The Herdr app

With `herdrBackend` set to `app`, the input (`collectors/herdr/app/`) reads the Herdr desktop app through its two command-line tools. It looks for them in `~/.local/bin`, then on the app's `PATH`, then on the login shell's `PATH` (`src/main/terminal/programPath.ts`), since an app opened from the Dock has no login `PATH`. It only reads; it never runs `herdr-app do`.

- **Layout.** `herdr-app ls` gives the spaces, their tabs, and the pane of each terminal. A space is a workspace, and the pane id (`p…`) is the `paneId`. It is read on start, when `hc events` says the app's `herdr-app` document changed (a few changes close together make one read), when the focus is on a pane it doesn't know yet, and once a minute in case it missed something.
- **Terminals.** `hc events` runs the whole time. Its first line is a snapshot of every terminal; then it sends each change: status, title, folder, labels, and terminals that are made, finish or are removed. A terminal that finishes or is removed closes its pane for the Board, even before `ls` catches up.
- **Focus.** Clicks in the app send no event, so the input asks `herdr-app status` for the focused pane twice a second, but only while the app is in front. The Mac input tells it which app is in front through a small shared object (`collectors/mac/frontmost.ts`, one per `CollectorEnv`). When nothing says which app is in front (the Mac input isn't running), it asks all the time. It also asks once on start and after each restart.
- **Pane info.** `agent` is `claude` while the terminal's status app is `claude-code`, and null for anything else. The status words `idle`, `working`, `blocked` and `done` stay as they are; any other word is `unknown`. The optional Claude Code hook in `extras/herdr-app/` labels each terminal with `claude.session` and `claude.cwd`. Those labels stay after Claude exits, so they only count while the status app is `claude-code`, or `claude-parked`: a parked Claude was stopped to save memory and comes back in the same pane, so the pane still holds its session (with no agent, as nothing runs). Opening that session's link then shows the parked pane instead of resuming the session a second time. A parked pane's name starts with "💤"; the Board leaves the sign out. Labels often land a moment after the status they go with, so when only a pane's session or name changes, the pane list goes out again. `agentSessionId` is `claude.session`. The hook labels the terminal it inherited from its parent, so a Claude run Daybreak starts would relabel the terminal Daybreak was opened from, and that pane's session would change with every Board or Ask AI run. Daybreak forgets which terminal and pane it was started from when it starts (`HC_TERMINAL_ID`, `HC_TERMINAL_SOCKET`, `HC_SCOPE`, `HERDR_PANE_ID`, `HERDR_ENV`), and keeps the variables that only say where herdr is. `cwd` is the folder of the program in front in the terminal, else `claude.cwd`, else where the terminal started, else the space's folder. `paneLabel` is the pane's name in `ls`, `title` the terminal title.
- **Pane names.** Neither `ls` nor `status` reports a pane's name, so the optional `claude-pane-title` mod (`extras/herdr-app/`) puts it on the pane's terminal as the label `herdr.pane_name` (and removes it when the pane has no name). The input reads it from that label, whatever runs in the pane, and falls back to the name `ls` gives. So card titles and the "in …" text on links use pane names as with the TUI.
- **What it sends.** The same five events, at the same moments: `panes` and `focus` on start and after each restart, `focus` when the focused pane or its folder changes, `agent-status` with `previous`, `tab-renamed`, `pane-closed` (each pane once), and `panes` again when a pane opens. Repos and Claude sessions go to the same shared lists as above.
- **Status.** `live` while `hc events` runs. When the app isn't running (`herdr-app` says "no Herdr window"): `off`, "The Herdr app isn't running". When `hc events` stops, or anything else fails: `error` with the reason. Either way it tries again after 1, 2, 4… s, up to a minute. Stopping the input stops `hc events`.

#### T3 Code

T3 Code runs Claude Code sessions as "threads". It runs next to herdr, not instead of it: the `t3Projects` setting ("T3 projects" in Settings) lists the folders T3 owns, and an empty list means no T3. The `t3` input (`collectors/t3/`) reads T3 through its command line (`t3`, found as above) and sends the same `herdr/*` events as the herdr inputs, so the engine treats a thread like a pane running Claude.

- **Threads.** Every 3 s it runs `t3 thread list --project <folder> --json` for each folder. A thread is a pane in a tab of its own, since a thread is one piece of work as a herdr tab is. Its workspace is its thread group, else its project folder. Ids start with `t3:` (`t3:<thread id>`), so nothing mixes them up with herdr's, and the commands know where to send them. A settled thread counts as a closed pane. The status words: every step of a run (`queued`, `preparing`, `starting`, `running`, and `waiting` on background work) is `working`; a run that `completed`, `failed`, was `cancelled` or `interrupted` is `done`; `idle` stays; a thread waiting for an answer is `blocked`. Any other word is `unknown`, and the input logs it once. A thread whose title changes sends `tab-renamed`, with the thread's pane and session keys so the reasoner knows which card it is for. Its folder is the project folder, so its repo and branch come as for any pane.
- **Sessions.** An imported thread's id is `import:claudeAgent:<session id>`. A thread started in T3 doesn't say its session, so a Claude Code hook (outside this repo) writes it: on each session start inside T3 (`T3CODE_THREAD_ID` is set), it writes the session id to `<Daybreak data>/t3-sessions/<thread id>`. Without the hook such a thread still shows, with no session.
- **Focus.** T3's window title is "<project> / <thread title>". The Mac input shares the focused window's title through the same small object as the frontmost app, and the input sends `focus` for the thread of that title while T3 Code is in front. Two threads with the same title: none, since a wrong focus is worse than none. This needs window titles on.
- **Both apps' panes.** Each app sends its own `panes` list (`host`: `herdr` or `t3`), which replaces only its own panes. The engine keeps a focused pane per app: herdr's counts while the terminal is in front, T3's while T3 Code is. A session open in both (parked in Herdr, going in T3) shows once: the link opens the app it last ran in, from the newest `entrypoint` in its transcript (`t3-code` or `cli`).
- **Status.** `live` while `t3` answers. When it doesn't: `off` with the reason, and the threads stay as they were until it answers again. With no folders set: `off`, "No T3 projects in Settings".

### Git input

The `git` input (`collectors/git/`) watches `HEAD` of each repo in `watchedRepos` (a leading `~` is fine) and of each repo the herdr input has seen.

- **Watching.** It resolves the real git folder (a worktree's `.git` file points to it) and watches that folder, not the `HEAD` file: git replaces `HEAD` by renaming a lock file, which ends a watch on the old file. It reads `HEAD` 100 ms after the last change.
- **What it sends.** `git/branch` when a repo is on a new branch, with `previous`. Keys: `branch:` and `ticket:` keys in the branch name. The first read of a repo is only the baseline, so nothing is sent on start.
- **Detached HEAD is skipped.** The repo keeps its last branch, and nothing is sent until it is on a named branch that differs from it. During a rebase, `HEAD` is detached, so it reads the branch being rebased (`rebase-merge/head-name` or `rebase-apply/head-name`) instead; a rebase sends nothing.
- **Deleted repos.** Deleting a folder sends no watch event, so every minute it checks that each watched repo still exists, stops watching the ones that don't, and looks again for missing ones.
- **Status.** `live`, with "Watching N repos" and "N repos not found".

### Journal input

The `journal` input (`collectors/journal/`) reads today's goals from my daily note, a plain Markdown file written by any app: `<journalFolder>/<Month>/<DD-MM-YY>.md` (e.g. `November/26-11-26.md`). `journalFolder` is a setting, empty by default; while it is empty the journal input shows "needs setup". It only reads the folder, never writes it.

- **The goals.** The top-level bullets (`-`, `*`, `+` or `1.`) between `# Daily Goals` and the next `# ` heading, without the marker or a task box (`[ ]`). Empty bullets are left out. Indented bullets are the goal's points: the parts of the goal above them, sent with it (`points`, by the goal's text). A goal with points becomes a topic (see "Topics"); the points make no cards themselves. Claude reads them to know what the goal really is.
- **Watching.** It watches the month folder, since the day's note may not exist yet. If the month folder doesn't exist either, it watches the journal folder until it appears. It reads the note 300 ms after the last change. At midnight it moves to the new day's note. As a safety net (iCloud can miss events), it checks again every 5 minutes.
- **What it sends.** `journal/goals` on start and whenever today's goals change, also an empty list when I remove them all (so the Board can drop their cards). Repeats are not sent, and nothing is sent while the note doesn't exist. Each send has its own event id (day, time and goals), so goals I remove and then add back reach the Board again.
- **Status.** `live`, with "N goals today" or "No goals yet in <file>"; `needs-setup` when the journal folder is empty or doesn't exist.

### Claude sessions input

Most of my Claude tabs run in the main checkout of the app repo, but work on something else: another repo, or a task that has nothing to do with the branch that checkout is on. The tab name ("claude chat") says nothing either. So the `claude` input (`collectors/claude/`) reads what each session is really about from its transcript.

- **Which sessions.** herdr tells the Board the Claude session id of each pane. The herdr input puts every id it sees in a shared registry, and this input reads those sessions only.
- **Reading.** It finds `~/.claude/projects/<project>/<id>.jsonl`, and looks again every 30 s for a session whose file isn't written yet. On start it reads only the last 2 MB (transcripts grow to many MB), then watches the file and reads only what was added, 1 s after Claude stops writing. It only reads `~/.claude`, never writes there.
- **What it keeps.**
  - My last 3 messages, cut to 300 characters. Tool output, reminders, slash commands and messages from other sessions are not mine, so they are skipped. Text I pasted is mine.
  - The Slack threads, PRs and Jira tickets I linked in any of my messages, read from the whole message before it is cut (at most 20). A link to a Slack reply counts as its thread. Other web links are often only reading matter, so they are left out.
  - The session's title: the one I gave it (`/rename`), else Claude Code's own.
  - The repos it works in, from its last 200 tool calls: file edits and writes count as edits, and reads, searches and `cd` or `git -C` in commands count as touches. Its own files in `~/.claude` don't count. An edit weighs 3 touches. Each repo gets its current branch, and goes to the git input so its branch is watched.
- **What it sends.** `claude/session` when the summary changes, with the session key, the branches of the repos it edits, ticket keys in its title, and the threads, PRs and tickets I linked.
- **How the engine uses it.**
  - **The repos it edits beat the folder it runs in.** When a session edits other repos and not its own folder, the folder's branch is ignored, and the repo it edits most is what I'm on (the span reads "Ghostty · daybreak @ main"). An edit in a checkout other tabs share gives no branch, since the branch may have changed under it.
  - **The session links its card**, ahead of the pane. A pane runs many sessions over a day, so a pane key never picks the card of another session.
  - **Titles.** A new card from a session takes its title first, then the pane's title, a PR, a branch or a ticket, then the name of the repo it edits, and the pane's name last (the name I gave the pane in herdr, or else its tab's). When the agent starts before its session is read, the pane's title (which is the session's title) still comes before the pane's name. Without an agent, a new card takes the pane's name first. Many of my tabs hold several pieces of work, so the pane name says more.
  - **An agent that started before its transcript was read** gets the session's keys on its card when the summary comes. A branch key can then merge it into the card of that branch, like a PR's.
  - **The links I give it.** The thread, PR or ticket I hand an agent is usually the work it is doing, so the agent's card gets it. But a link I give only as an example ("do it like PR #12") is not, so one that another card already has is left off: linking it would merge the two cards. The reasoner can still merge them when they are the same work.
  - **The reasoner** sees, for the cards and unlinked spans in its prompt, each session's title, folder, repos and my messages (minus any that match an ignore pattern). It runs 2 min after a session is first read, and names the card after the work, or links and merges it.
  - **Private session repos** (`privateSessionRepos`, in Settings; empty by default). A session that runs in or works in one of these folders reaches the reasoner only as "a session in daybreak": no title, messages, branch or files. It still knows I'm working on that repo. Why: when I talk in a session about the Board itself, the reasoner read it as a request and once merged two topics I had only asked the coding session about. This covers what the session input reads. Terminal tab names and window titles come from other inputs, and they still show.

### IDE projects input

Android Studio's window title names the project, not its folder: "AcmeApp – DarkModeController.kt". Every worktree of the app repo is called AcmeApp, so the title can't say which worktree, or which branch, I'm on. The `ide` input (`collectors/ide/`) reads it from the IDE instead.

- **Where.** Each JetBrains IDE keeps `options/recentProjects.xml` in its settings folder, one per version: `~/Library/Application Support/Google/AndroidStudio2026.2.2/`, or `…/JetBrains/IntelliJIdea2026.1/`. The input takes the folder whose file was written last, per IDE (Android Studio, IntelliJ IDEA and CE, WebStorm, PyCharm, GoLand). It only reads these folders.
- **What it reads.** The projects marked `opened="true"`: the folder, the project name, the window title the IDE last saved, and when the window was last brought to the front. Each project gets its repo and current branch, and the repo goes to the git input so its branch is watched.
- **When.** On start, then 0.5 s after the IDE writes the file, which it does when a project opens or closes, or its window comes to the front. A check every 2 min catches a missed write or a new IDE version.
- **What it sends.** `ide/projects` per IDE, with every open project, only when the list changed. No keys: a project says where I could be, not that I'm there.
- **How the engine uses it.** When an IDE is in front, the open project its window is gives the repo and branch (see Context in "How the engine works"). Then the usual branch and ticket keys apply, so time in Android Studio on the ABC-456 worktree goes to the ABC-456 card.

### Labels

One label per card, from the list in `src/shared/board/labels.ts`. One label, not several, so each minute counts once when time is added up per label.

- **Who sets it.** First the rules, where it is clear: an agent's card, or a card made from my branch or Claude session, is Development; a review asked of me is Code review; my own PR is Development; a meeting is Meeting. Support is helping someone else (their problem, a support question, release or support duty); debugging my own work is part of that work, usually Development. The rules only fill a card that has no label yet. Claude labels the rest (asks are Discussion unless it says otherwise) and may fix a label that is clearly wrong. I can set it in the card's details; then it is locked, like a title I set.
- **Where it shows.** A chip on the card and in its details (click it to change the label), and next to the card in the Board events window's decisions.
- **Time per label.** The sidebar's "Time by label" shows today. `board:labelTime` gives it for any range of whole days (`{ from, to }`), for later questions like "how long did I spend in code review this week". Only my own time counts (not agents', away or private time). Time on a card with no label is "No label". Time on no card is "Work, not linked to a task" when it was in a work app (see below), else "Not linked to a task". The day file (`days/<date>.json`) has it too, as `timeByLabel`.

### Topics

A topic is a short-lived chunk of work that several cards belong to. For example, the topic "Onboarding" holds the card "Review PR #229", the card "Review analytics PR #512", the meeting card "Team sync" and a Slack discussion card. A label says what kind of work a card is; a topic says which piece of work it is part of. A topic is narrower than a label and lasts days or weeks, not forever.

- **Why.** One journal goal, "Onboarding", once became one card that took in two PR reviews and a meeting. Claude later renamed it to be about one PR only, and that PR's merge closed it while the other PR was still open. With topics each PR keeps its own card, and the topic ties them together. Meeting keys only go on the meeting's own card, so a topic is also how a meeting is tied to the work it is about.
- **The model.** A topic has an id, a name, a colour, when it was made and when it was closed. A card has one topic at most. Closing a topic does not touch its cards. A merge keeps the topic of the card that stays, or takes the other's.
- **Where topics come from.**
  - **Journal goals.** A goal with points becomes a topic, not a card (one or the other keeps it simple: the goal's parts are the cards). Its id comes from the journal event, like a rule card's, so a replay makes the same id. A one-line goal stays a card. When I write the goal line first and its points a moment later, the card the line made (if nobody touched it yet) gives way to the topic. Ticking the goal (`[x]`) closes its topic. Removing the goal closes its topic only while no card is in it; else it stays, and Claude or I close it.
  - **Claude.** It puts cards that are clearly about the same thing in a topic: a shared ticket, a feature branch, a Slack group chat, a goal's points, a meeting about the work. It uses an open topic when one fits. It closes a topic when all its cards are done and nothing happened on it for a few days. A ticket's Jira epic is a hint it may use, not a rule. Code never puts cards in topics by itself.
  - **A goal card into a topic.** When Claude sees that a one-line goal's card is really several pieces of work, each with its own card, it may turn the goal card into a topic (`goalToTopic`): a new topic named after the goal, those cards in it, and the goal card leaves the board. Only a goal's own card can be turned into a topic (not a card the goal joined), and not one I changed anything of. From then on the goal maps to the topic: the note doesn't make the card again, and ticking or removing the goal acts on the topic as above.
  - **Me.** I can make a topic for a card ("New topic…" in its right-click menu or its details), put a card in a topic or take it out, and rename, close or open a topic again from the Topics strip. **Merge into** (on the strip, with an open topic shown) moves all its cards into another open topic, done ones from earlier days too, since those aren't on today's board to move one by one. Then it closes the topic. It is logged as one topic change per card and a close, so a replay does the same. My choice locks it: Claude and the rules can't change that card's topic, or that topic's name or open state, afterwards. Claude can't put a card in a closed topic; I can.
- **The log.** Every topic change by me or Claude goes into the decision log, under the topic's id (random for mine and Claude's), so a replay makes the same topics, with the same ids and cards (see "Decision log").

### Meetings

Teams gives a meeting or call a window of its own, named after the meeting ("All hands - November 2026"). Its main window is named after the view on screen ("Calendar", "Chat | Alice | Microsoft Teams"), and the lobby is "Meeting join | Microsoft Teams meeting". So a Teams window is a meeting when its title, without a trailing " | Microsoft Teams", has no " | " left and is not one of the views (`engine/meetings.ts`). This needs window titles turned on.

- **The key.** `meeting:<title>@<day>`, with the title in lower case and single spaces. Every stretch in the same meeting that day joins one card. The calendar input makes the same key from an event's title and the day it starts, so both join the same card.
- **Sitting still in a meeting.** While a calendar meeting is on and I give no input, I'm not away: the Board says I'm in the meeting, from its start or my last input, whichever is later, until I touch the Mac again or the meeting ends. Then that time goes to the meeting's card (a Teams window of the same meeting is already that). Being still in a meeting also lets its card take Focused. Lock and sleep are still away, meeting or not. When the meeting ends and I'm still idle, away starts at its end. A private meeting (its title matches an ignore pattern) counts as private time.
- **The card.** Made like any other once I've been in the meeting for the focus time, titled after the meeting and labelled Meeting. It moves to Focused like any card.
- **Done.** A meeting waits on nothing, so when another card takes Focused, or Focused empties, the meeting card goes to Done ("Done: you left the meeting") instead of Waiting for me. Time back in the meeting still goes to it, and after the focus time it comes back to Focused. A meeting card still open on a later day goes to Done then. Before the meeting starts (by the calendar), leaving its card isn't leaving the meeting: the card goes to Today instead ("Paused 10:03: the meeting starts at 14:00"). A work card that also has a meeting linked (it has a PR, ticket, branch or Claude session) is not a meeting card: leaving the meeting doesn't finish it.

### Analytics

The **Analytics** tab shows how I spend my time, by card label, and by topic. It has:

- **Time per day:** a bar for each day of a week (Monday to Sunday) or a month, split by label. Arrows move to the week or month before; "This week" comes back.
- **Share by label:** a ring with each label's share of the range. Clicking a label lists what is behind it: the cards and the time on each. For "Not on a card" and "Work, not on a card" it lists the apps instead, and for Meeting also the calendar meetings with no card.
- **By label / By topic:** a switch on that panel. By topic, the ring shows each topic's share, in the topic's colour. "No topic" (time on a card with no topic, on no card, or private) is its own grey slice and is never left out. A meeting card in a topic counts under that topic. Clicking a topic lists its cards. The bars per day stay by label.
- **Your year:** a small square for each day of the last 53 weeks, darker the longer I worked (under 2 h, 2–4 h, 4–6 h, 6 h or more). Pointing at a square shows the day's hours and its main label.
- **Figures** for the range: my time, how much of it was not on a card (and how much of that was in work apps), agent time, and the **Daybreak cost** (what the Board's own Claude runs cost, with a tiny bar per day).
- **You / Agents** switches the bars and the ring between my time and my agents' time.

Clicking a day (a bar or a square) opens that day's board in the Day tab, the same as picking it in the day picker.

How the time is counted:

- **Every minute counts once**, under the label of the card it was on. Time on a card with no label is "No label". Time on no card is "Not on a card", shown in grey in every chart. It is never left out: today about half my time is not on a card, and hiding it would make the rest look bigger than it is. Private time is its own grey slice.
- **Work apps.** Most time on no card is in Slack, Teams, Outlook, herdr or the Board itself. That is still work, just not any one task, so it is "Work, not on a card", a darker grey, apart from time that is really unknown. Which apps count is the Board setting `workApps` (bundle ids; Slack, Daybreak, the Herdr app, T3 Code, Teams and Outlook by default). herdr in a terminal always counts. The setting applies to past days too, since it only sorts the stored time. Agents' time on no card stays "Not on a card".
- **Meetings.** My time on no card while a calendar meeting is on counts as Meeting, since I was most likely in it. Time on a card keeps the card's label. When two meetings overlap, the one that started last wins, as on the Board. The calendar comes from the stored agendas, and events are kept for about six months, so older days only have the meetings that had a card.
- **The day starts at 07:00**, as on the Board. Time before 07:00 is the night and is left out. Away time counts from when my day starts, the same way as on the Board.
- **Agent time** is apart from mine. Agents can work at the same time, so their total can pass 24 h a day.
- A card counts under the label and topic it has now, not the ones it had back then. This holds for past days too.
- **Cost:** Claude runs are kept for about six months, so older days show no cost.

**How it works.** `board:analytics` (`{ from, to }` days, at most 400, read only) answers with each day's time per label (mine and agents'), the totals for the range, what is behind each label, and the cost per day. Main does all the adding up, in `buildAnalytics()`. It takes plain lists (spans, cards, calendar events, Claude runs) and the clock, and reads nothing itself, so a day rebuilt some other way can be fed in the same way. The tab asks for the range shown and for the year, and asks again every minute.

### Board events window

A window to keep on the side, to see what the Board knows and why it decides what it does. Open it with **Events** in the Board's title bar. In the app it is its own window; opening it again brings it to the front. In browser mode it opens in a new tab.

- **What the Board thinks now**, at the top, live:
  - what I'm on: the open span, how long, and its card (or "not linked")
  - a switch that is still folding, and when it counts as its own time
  - the card in Focused, and which card takes Focused next, or empties it, and in how many seconds
  - the context: app, window title, herdr workspace › tab › pane, Chrome tab, repo and branch
  - the keys it matches cards with. Blue keys can make or join a card; grey ones can only find one. No keys means no card can be found or made, which is often why time stays unlinked.
  - the Claude session in the focused pane: its title, folder, the repos it edits and my last messages
  - Claude's last run
- **Events**: every event the inputs stored, newest first, one line each. Click one for its keys and its full payload. Filter by input with the chips (they show counts; T3 Code's events have their own chip, though they are stored as herdr events), or search any text, payloads included. **Pause** keeps the list still while new events keep coming in.
- **Decisions**: the cards' trail: each move, link and name change, by the rules, Claude or me.
- **Claude use**: what the Board's own Claude runs used today: the Slack and Jira checks (Haiku) and the Board's decisions (Sonnet). For each kind it shows the runs, the tokens and the cost, with a total, yesterday's total, and today's runs one by one. The cost is what Claude reports the same use would cost on the API. On a subscription I don't pay it; it shows how fast the Board uses my limits.

**How it works.** On open the window asks for the last 500 events and trail entries (`board:inspect`). After that the Board pushes what's new with each snapshot, at most every half second (`board:inspector`), but only while the window is open, so it costs nothing otherwise. The engine's view comes from `Engine.inspect()`, which only reads. Private time shows as "Private", the same as it is stored. The window keeps the last 2000 events.

### Claude use

Every Board run of `claude -p` (each Slack and Jira check, each reasoner run) reports what it used to the poll host (`PollHost.recordRun`). The Board stores it in the `claude_runs` table: when it started, what it was for (`slack`, `jira`, `reasoner`, `ask`, `place`), the model, how long it took, the input, output, cache-read and cache-write tokens, the cost from the result event, and whether it worked (`ok`), failed (`failed`) or was cut short by the usage limit or a stop (`skipped`). Runs are kept as long as events (about six months), so months can be compared. `board:usage` (`{ from, to }` days, read only) answers with the totals per day and kind and the runs of the last day. Each run also writes one log line with its time, tokens and cost.

### Decision log

The trail says in words why a card moved. The **decision log** (`decisions` table) says it in a form code can use again: each thing I or Claude did to a card, so a replay of the day (see "Past days") can do it again without asking Claude.

- **What is logged.** Every card action of mine: add, move, place within a lane, send to the bottom, rename, label, link, unlink, set or clear its topic, mark done, keep and "not mine". Every change of Claude's that applied: create, rename, label, link (keys, and stretches of time by their start and end, since replayed spans get new ids), move, merge, done, dismiss, set a card's topic, and turn a goal card into a topic. Topic changes by me or Claude too: make, rename, close and open again. A change that was refused is not logged.
- **What is not logged.** Rules and events. A replay works them out again with the current rules, which is the point.
- **Each entry has** its time, who (`you` or `claude`), the card id, the card's links at that moment, Claude's reason, and the change itself as JSON. A change to a topic itself has the topic's id where the card id goes, and no links.
- **My changes go through one function** (`history/yours.ts`), used by the live Board and by the replay, so both write the same trail.

### Past days

I can look at the Board as it was on any past day, in two ways:

- **Today's rules** (`replay`). The day's saved raw events go through the engine I run now, so a rule I fixed since then fixes that day too. That is the point: newer rules are closer to what really happened. What I and Claude decided that day comes from the decision log and is done again at its time. Claude is never asked: the replay runs with no reasoner.
- **As it was** (`saved`). The board saved that day (see "Storage"). For days before boards were saved in the database, the `days/<date>.json` file stands in. This is the default, because it shows at once, while a replay late in a busy week can take several seconds. A day with nothing saved says so and points to "Today's rules".

How a replay works (`src/main/board/history/`):

- **A store in memory.** Each replay makes a fresh store that lives only in memory, and its own clock. The clock jumps from event to event and fires the engine's timers on the way, so Focused still moves after 90 s. Over a long quiet stretch a repeating timer fires only twice, so a night costs nothing.
- **Event order.** Events are read in the order they were stored, as the live engine got them. The clock never goes back: an event stored late (a Slack message from a poll) counts at the time it came in. Events stored at the same time are one batch, as they were live.
- **Days follow on, in runs of up to a week.** Each day starts from the board the replay of the day before ended with, with a fresh engine, as if the app restarted at midnight (the engine sees the 12 hours before, as after a restart). A run starts on a Monday, from the board saved in the 3 days before it. With none there, it starts a week earlier, and so on back to the first day that has events. **Why:** a day then never needs more than a week of replay (a busy day takes a second or two), and the answer is the same whichever day I ask for first, so finished days are kept in memory.
- **Topics.** A decision about a topic finds it by its id, which the log keeps. Goal topics come back under the same id because the rules make them again from the same journal event. The board a run starts from brings its topics with it, and the saved day board (see "Storage") keeps the topics and each card's topic, so "As it was" shows them too.
- **Decisions find their card** by id first (rule cards get the same id from the same events, see "Card ids"), then by where a merged card went, then by the card's links at the time: the one card that shares the most of its ticket, branch, PR, Slack, meeting or Claude session keys. That card then takes the old id, so later decisions find it by id. If no card fits, two fit equally, or the one that fits is another card the log names, the decision is **skipped** and listed with the day, never put on a guess.
- **At a time.** A replay can stop at a time of the day instead of its end.
- **What differs from live.** A minute with no keyboard or mouse input is saved as a `power` event (`idle` at the last input, `input` when it comes again), so the replay waits for input before moving Focused just as the live board did, to within the 15 s idle check. Only today's settings are used.
- **On screen.** The picked day lives in the page (`useBoardView.ts`), so the title bar, columns and sidebar agree. A past day hides Add task, Refresh and Events, cards can't be dragged or changed, and a line under the title bar says which mode it is and how many decisions were skipped. Browser mode's demo saves today's board as yesterday's, so "As it was" has a day to show.
- **Filling in the past (one-off).** Before the decision log, only the trail's sentences said what I did. On start, once, the Board reads my sentences back into decisions ("You moved it to Parked", "You said it is not yours", renames, labels, links…), with the card's links as they are now. A move within a lane can't be read back (the trail doesn't say where), so it is left out. Claude's sentences only give its reason, so its past changes stay unknown. On my data this read 44 of 46 lines back.
- **Who can ask.** `board.pastDay({ date, mode, at? })` in main (for later uses, like analytics), and `board:pastDay` from the page. Today and later can't be replayed (today is the live board), nor days whose events are gone (older than about six months).

### Browser mode

`npm run web:demo` seeds a demo Board in the demo's temp folder: cards in every lane, a day of spans, input statuses and a reasoner run. Its clock reads 15:40 today, whatever the real time. Without `--demo`, browser mode runs an empty Board in a temp folder with no inputs. It never uses the app's real Board folder.

### Live run (debugging)

`npm run board:live` runs the Board headless with the real inputs and engine, without Electron, in a new temp folder (never the app's own). It prints the inputs, events per source, open spans, the "now" and the cards per lane every 30 s, and writes `snapshot.json` to the folder when it stops (after `--minutes`, 10 by default, or on Ctrl-C).

- `--active`: count me as active. Without it, idle time comes from `ioreg`, so being away for 5 minutes stops the polls.
- `--claude`: run the Slack and Jira polls and the reasoner for real. `--reasoner-runs N` caps the reasoner (3 by default); `--reasoner-only` runs the reasoner but skips the Slack and Jira polls.
- `--dir <folder>`: use this folder, e.g. to run again on the same data. `--settings '<json>'`: change settings first, e.g. `'{"pollMinutes":{"slack":60}}'`.
- `--herdr app`: listen to the Herdr desktop app instead of the herdr TUI (`tui` by default).

Pass flags after `--`: `npm run board:live -- --active --minutes 5`.

### Tests

`src/main/board/testSupport.ts` has a `FakeClock`, a `FakePower` and a `FakeIpc`. Board tests run the real store in a temp folder.
