# Extras for the Herdr app

Only for people who set **Which herdr** to the Herdr app in Settings. The herdr TUI needs none of this: herdr's own Claude Code integration already tells the Board everything.

The Herdr app doesn't report two things the Board wants. These two small add-ons fill the gap. Both are optional.

## `herdr-app-session.sh`: which Claude session runs in which pane

A Claude Code `SessionStart` hook. It labels the Herdr app terminal that runs Claude with `claude.session`, `claude.cwd` and `claude.transcript`.

**With it:** the Board links each pane to its Claude session, so a card shows where its session runs and clicking it opens that pane.
**Without it:** the Board still sees your Claude sessions and your panes, but can't tell which session is in which pane.

Install: copy it to `~/.claude/hooks/`, then add it to `~/.claude/settings.json`:

```json
{
  "hooks": {
    "SessionStart": [
      { "hooks": [{ "type": "command", "command": "sh ~/.claude/hooks/herdr-app-session.sh" }] }
    ]
  }
}
```

It needs `python3` and the app's `hc` tool (in `~/.local/bin` or on your PATH). Outside a Herdr app terminal it does nothing.

## `claude-pane-title/`: pane names

A Herdr app mod. It names each Claude pane after its Claude session title, and writes every pane's name onto its terminal as the label `herdr.pane_name`, so tools outside the app can read it.

**With it:** card titles and the "in …" text on links use your pane names, as with the TUI.
**Without it:** the Board uses the name `herdr-app ls` reports, which most panes don't have, so cards and links show less helpful names.

Install: copy the folder to `~/.config/herdr-app/mods/claude-pane-title/` and restart the Herdr app.
