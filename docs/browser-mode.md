# Browser mode

Daybreak can also run in a normal web browser. This is mainly so an AI agent (like Claude, using Playwright) can look at the app and click through it. The Electron app is still the main way to use Daybreak.

## Run it

```bash
npm run web        # real mode: your routines folder and the real claude CLI
npm run web:demo   # demo mode: example data and a fake claude
```

Both build the app first, then start a small server and print a link like this:

```
Open: http://127.0.0.1:5199/?token=abc123…
```

Open that link. The page keeps the token for that tab, so a reload still works. A new tab or a new browser needs the full link again.

Options (after `--`, e.g. `npm run web:demo -- --port 6000`):

- `--port <n>` — the app's port (default 5199, or `DAYBREAK_PORT`).

Stop it with Ctrl-C. Demo mode then deletes its temp folder.

## Demo vs real

|                    | `npm run web:demo`                          | `npm run web`                    |
| ------------------ | ------------------------------------------- | -------------------------------- |
| Routines folder     | a new temp folder, filled with example data | the app's routines folder         |
| Claude             | the fake `claude` from `test/fake-claude/`  | the real `claude` CLI            |
| Links and files    | not opened; a toast says what would open    | opened on your Mac with `open`   |
| "Open in terminal" | not opened; a toast says what would run     | opens herdr or Ghostty, as usual |
| Banner at the top  | "Browser mode" and "Demo data"              | "Browser mode"                   |

The demo runs the real engine on its temp folder. Only `claude` is fake: it gives made-up answers, and never calls the real Claude.

What the demo has:

- Three sources and three routines (`standup-notes`, `ci-report`, `review-reminders`).
- On Today:
  - a run that waits at an approve gate, with two things you can edit and approve;
  - a run that waits at its report, with changes and their links, a warning, a step output shown in full, and two source steps that ran at the same time;
  - a failed run, so you can try "Retry from this step";
  - yesterday's standup run, whose retro proposals wait for you.
- In History: older runs that are done or dismissed.

Things you can do, and what happens:

- **Approve** the standup gate: the `post` step runs, then the run waits at its report.
- **Retry from this step** on the failed run: the step runs again, then the run waits at its report.
- **Run now** on a routine page: all steps run, then the run waits at its report. Sources that keep their data for the day show "Used saved data".
- **Approve** a retro proposal: the app writes the new `draft.md` and commits it in the temp folder.
- **Done** and **Dismiss** close a report.

The demo also has a **Board** (`src/main/board/demo/`), seeded in its own temp folder with a clock that always reads 15:40: cards in each lane, linked PRs, Slack messages and agents, a day of time spans, and inputs that only report a status. Nothing polls and nothing reaches the real Board.

In the builder, save a routine with a new agent or script step. The chat opens and "writes" placeholder files for the new steps. Save commits them to the temp folder. A routine made this way runs with made-up output.

Two tests check the demo: `src/server/demo/demo.test.ts` (the seed and the actions, with no browser) and `test/e2e/browser-mode.test.ts` (the real page in Chromium). Both run with `npx vitest run`. The browser test is skipped when Chromium is not installed (`npx playwright install chromium`).

## Safety rule for agents

**In real mode, never approve a gate, retry a step, start a run or save in the builder without the user's OK.** Steps after a gate can change real things (tickets, messages, notes). "Run now" and "Retry from this step" also start real Claude runs, which use the user's subscription. Ask first. If you only need to look at the UI, use demo mode.

## What is different from the Electron app

- No Dock badge, menu bar icon or open at login. These settings do nothing here.
- No OS notifications. They show as toasts in every open tab instead.
- Wake from sleep is found by watching for clock jumps (a timer that fires more than 2 minutes late).
- Only `127.0.0.1` is used, and the server only answers for the hosts `127.0.0.1` and `localhost`. The WebSocket needs the token and refuses pages from other origins.

## look.mjs: let an agent see the app

`scripts/look.mjs` opens a page in headless Chromium, runs a few steps, then prints what is on the page.

```bash
npx playwright install chromium   # once
node scripts/look.mjs '<url with token>' '<steps as JSON>' [--snapshot] [--dark]
```

- Without `--snapshot` it prints the page's visible text. With it, it prints the accessibility tree (roles and names), which is best for finding buttons to click.
- `--dark` uses the dark theme. `--width` and `--height` set the window size.
- Screenshots are saved in `.look/` (ignored by git). If a step fails, it saves `failed-step-<n>.png` and stops.
- Every run starts a fresh browser, so always pass the link with the token.

Steps, run in order:

| Step         | Example                                                     |
| ------------ | ----------------------------------------------------------- |
| `goto`       | `{"goto": "/"}`                                             |
| `click`      | `{"click": {"role": "button", "name": "Run now"}}`          |
| `click`      | `{"click": {"text": "Standup notes"}}`                      |
| `fill`       | `{"fill": {"label": "Message the builder", "value": "Hi"}}` |
| `press`      | `{"press": "Enter"}`                                        |
| `wait`       | `{"wait": 1000}` or `{"wait": {"text": "Done"}}`            |
| `screenshot` | `{"screenshot": "today.png"}`                               |

A target can be `{role, name}`, `{text}`, `{label}`, `{placeholder}` or `{css}`. `{role, name}` and `{text}` match part of the text unless you add `"exact": true`.

Example: open the gate, approve it, and take a screenshot of the report.

```bash
node scripts/look.mjs 'http://127.0.0.1:5199/?token=…' '[
  {"click": {"role": "button", "name": "Standup notes: Waits for approval"}},
  {"click": {"role": "button", "name": "Approve all 2"}},
  {"wait": {"text": "What changed"}},
  {"screenshot": "approved.png"}
]'
```

Then read `.look/approved.png` to see the result.
