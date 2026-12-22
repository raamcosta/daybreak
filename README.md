# Daybreak

A macOS app that prepares your daily work chores with Claude Code before you start your day, and a Board that keeps track of what you're working on. Steps only read unless you let them write, and you can put an approve step before any write.

- [Design](docs/design.md) — what it is and why.
- [Browser mode](docs/browser-mode.md) — run it in a browser, with demo data, so an agent can drive it.
- [Command line](docs/command-line.md) — `daybreak board …` and `daybreak time …` change the Board from a terminal.

Built with Electron, React, TypeScript, Tailwind and shadcn.

## Setup

### What you need

- A Mac with Apple Silicon. `npm run install:mac` only builds for it.
- Xcode command line tools (`xcode-select --install`). They build the small Swift helper that tells the Board which app is in front and which meeting you're in.
- Node 22.5 or newer.
- [Claude Code](https://code.claude.com), installed and logged in. Daybreak runs `claude` with your own account and plan, and finds it through your login shell. Set `DAYBREAK_CLAUDE_PATH` if it can't.

That's enough for routines, Today, History and the Board's time tracking.

### Optional: what each extra gives you

| Install                                                                                | What you get                                                                                                                                                                                                                                                    |
| -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| herdr (the TUI or the Herdr app)                                                       | "Open in terminal", and **interactive routine steps**, which can't run without it. The Board also follows your agents and tabs. Pick which herdr in Settings. The app looks for it in `~/.local/bin`, then on your PATH.                                        |
| Ghostty                                                                                | The terminal Daybreak works with. The herdr TUI runs in it, the Board only counts herdr TUI time while Ghostty is in front, and "Open in terminal" opens a Ghostty window when herdr isn't running. Install it if you use herdr or "Open in terminal".          |
| `gh`, logged in                                                                        | The Board's GitHub input: your PRs and reviews asked of you.                                                                                                                                                                                                    |
| The Claude Code **Slack** plugin, or the claude.ai Slack connector                     | The Board's Slack input: DMs and mentions.                                                                                                                                                                                                                      |
| The **Atlassian** plugin, Atlassian's MCP server, or the claude.ai Atlassian connector | The Board's Jira input: your issues.                                                                                                                                                                                                                            |
| The Chrome extension in `extensions/chrome`                                            | The Board sees your active tab in Google Chrome (other browsers aren't tracked). Load it unpacked, then paste the token from Board settings.                                                                                                                    |
| A folder of daily notes in Markdown                                                    | Today's goals as Board cards. The Board reads `<folder>/<Month>/<DD-MM-YY>.md` (e.g. `December/21-12-26.md`) and takes the top-level bullets under a `# Daily Goals` heading. Any app that writes plain Markdown files works. Set the folder in Board settings. |

Using the Herdr app instead of the TUI? Two optional add-ons in [`extras/herdr-app/`](extras/herdr-app/README.md) let the Board tell which Claude session runs in which pane, and show your pane names.

If your Slack or Atlassian tools have other names in Claude Code, add their prefix (`mcp__<server>__`) under **Slack tools** or **Jira tools** in Board settings. An input that isn't set up shows "needs setup" or an error in the Board's sidebar. The rest keeps working.

### First run

1. `scripts/setup-signing.sh`, once per Mac. It makes a local signing certificate, so macOS keeps Daybreak's permissions (Accessibility, Calendar) across installs.
2. `npm install`, then `npm run install:mac` to install Daybreak.app, or `npm run dev` to try it first.
3. Allow Calendar access when asked. Turn on window titles in Board settings if you want them (that asks for Accessibility).
4. Create your first routine with the builder. Daybreak ships with no routines.

### Where your data lives

- **Routines, sources and app settings:** the routines folder. It's `~/routines` if that folder already exists, else `~/Library/Application Support/Daybreak/routines`. Settings shows it, with a button to open it. It's a git repo, and saving a routine commits it. Add your own remote if you want a backup. Removing the app does not delete it.
- **The Board:** `~/Library/Application Support/Daybreak/board/`. It's private and never committed anywhere.

### Good to know

- Steps are read-only unless you tick **Can write** for them. A step that can write runs Claude **without asking for permission** (`bypassPermissions`), so it can finish while you're away. Put an approve step before it if you want to check its plan first. The report lists every change it made. Board polls only read, and only with the few tools they need.
- Meetings come from your macOS Calendar, so any calendar account works. Telling that you're in a call from the window in front only works for Microsoft Teams for now.
- Everything runs with **your own** logins: Claude, `gh`, Slack and Jira see what you can see.

## Run it

```bash
npm install
npm run dev        # start the app with hot reload
npm test           # run all tests (Vitest)
npm run typecheck  # check types
npm run lint       # ESLint + Prettier
npm run build      # typecheck and build into out/
npm run web:demo   # run in a browser with demo data (see docs/browser-mode.md)
npm run install:mac # build Daybreak.app and install it in /Applications
```

The installed app opens at login. It and `npm run dev` must not run at the same time, because both would start the scheduled routines. `install:mac` stops if dev mode runs. It moves the old app to the Trash. Run `scripts/setup-signing.sh` once per Mac first: it creates a local signing certificate, so macOS keeps Daybreak's permissions across installs.

Tests never call the real `claude` CLI.

On macOS, `npm install` also renames the dev copy of Electron to Daybreak.app and gives it the Daybreak icon (`scripts/dev-app-name.mjs`), so the Dock, menu bar, Cmd-Tab and notifications say "Daybreak" in dev too. Restart `npm run dev` to see it.

## Layout

- `src/main/` — Electron main process. One folder per area (`routines/`, `claude/`, `scheduler/`, …).
- `src/main/wiring.ts` — builds every service; Electron (`src/main/index.ts`) and browser mode both call it.
- `src/main/control/` — the socket the `daybreak` command line talks to (see docs/command-line.md).
- `src/server/` — browser mode: a local web server that runs the same wiring without Electron.
- `src/preload/` — the bridge that exposes `window.daybreak` to the page.
- `src/renderer/` — the React app. `components/ui/` holds shadcn components, `features/` holds screens.
- `src/shared/` — types used by both sides, including the IPC channel list in `src/shared/ipc.ts`.

## Contributing

Changes go through pull requests to `main`:

1. Make a branch and commit your change.
2. Run `npm run typecheck`, `npm run lint` and `npm test`. All three must pass.
3. Open a pull request. It needs one approval before it can merge, and it merges as one squashed commit.

If you use Claude Code here, it follows `CLAUDE.md`: anything you can do in the app should also work from the `daybreak` command line.

## License

[MIT](LICENSE.md)
