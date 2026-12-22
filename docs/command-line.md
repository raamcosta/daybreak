# The `daybreak` command line

Changes the Board from a terminal, or lets Claude change it for me when I ask. It talks to the running app, so the app must be open.

```bash
daybreak board list                 # the cards on the board, by place (--done adds done ones, --json for scripts)
daybreak board show <card>          # one card and its links (--json for scripts)
daybreak board add "Review PR #54" --link https://github.com/o/r/pull/54 --label code-review   # --place <place>, else today
daybreak board move <card> waiting-others
daybreak board done <card>
daybreak board dismiss <card>       # not mine: off the board for good
daybreak board rename <card> "New title"
daybreak board link <card> <link>...
daybreak board unlink <card> <link>...
daybreak board label <card> <label|none>
daybreak board merge <card>... --into <card>   # the cards go into the --into card, which keeps its title and place
daybreak time list                  # my stretches of time today, with the task each is on (--json for scripts)
daybreak time link <stretch>... --to <card>
daybreak time unlink <stretch>...   # off its card for good: the Board and its Claude leave it off
daybreak time away <stretch>...     # I was away then, though the Mac saw me
```

- `daybreak help`, `daybreak` on its own, `daybreak board` or `daybreak time` on its own (or with `help`), or `--help` / `-h` anywhere on the line prints the whole manual: every group of commands (`board` and `time`), with no error. A title that is "help" is still a title, and so is anything after `--`.
- `<card>` is a card id, or its start (at least 4 characters). `list` shows the first 8.
- `<link>` is what the card's "Add a link" box takes: a GitHub PR, a Slack or Jira link, any web page, or a ticket key like `ABC-101`.
- `<stretch>` is a stretch id from `daybreak time list`, or its start (at least 4 characters). These are the stretches on the "Your day" bar, today only. Only stretches that have ended can be unlinked or marked away.
- Places: `today`, `focused`, `agents`, `waiting-me`, `waiting-others`, `ongoing`, `parked`, `done`.
- Labels: `development`, `code-review`, `meeting`, `discussion`, `support`, `planning`, `docs`, `learning`, `tooling`, `admin`.
- `merge` moves each card's links, tracked time and history to the `--into` card, and the card is gone. A label or topic moves too when the `--into` card has none. It is the same merge the Board's Claude does, and it is in the decision log as mine.
- Every change counts as mine, exactly as if I made it on the Board: it is in the card's history as "you", and the title, place and label I set this way are locked like any I set by hand.
- Exit codes: 0 done, 1 the Board refused or the app isn't running, 2 a wrong command line (the usage is printed).

## How it works

- The app listens on a Unix socket, `~/Library/Application Support/Daybreak/control.sock`. A Unix socket is local: it is a file, not a network port, and only my user can open it (the file is `0600`, in a folder that is mine only). Dev mode and the installed app share this folder, so whichever started last owns the socket. Run only one of them.
- Each command is one connection: the command line sends its arguments as one line of JSON, `{"args": ["board", "list"]}`, and the app answers with one line, `{"stdout": "…", "stderr": "…", "code": 0}`. The app parses the arguments and does the work (`src/main/control/`), so the command line itself stays a few lines (`resources/cli/daybreak.mjs`).
- Changes go through the same Board actions as clicks on the Board, so the same rules and checks apply, and the open window updates at once.
- The command line runs on the Node inside Daybreak.app (`ELECTRON_RUN_AS_NODE`), so it needs nothing else installed. `npm run install:mac` links it as `~/.local/bin/daybreak`. A file already there that isn't that link is left alone.
- `DAYBREAK_SOCKET` points it at another socket (say the dev app's).
