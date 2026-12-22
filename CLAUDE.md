# Daybreak

## The `daybreak` command line

Agents use the `daybreak` command line to act on the app for me (see `docs/command-line.md`), so it should keep up with what I can do by hand. When a change adds or changes something I can do in the app, update the command line in the same change: the command in `src/main/control/commands.ts`, its part of the manual there, its tests, and `docs/command-line.md`.

That covers a new Board action, a new lane (it needs a place name in `PLACES`), a new kind of link, or a renamed concept. Changes to how the Board tracks work, to the reasoner, or to how the screens look leave the command line as it is.

A new area of the app (routines, say) gets its own group, `daybreak <group> <command>`, and its own section in the manual that `daybreak help` prints.
