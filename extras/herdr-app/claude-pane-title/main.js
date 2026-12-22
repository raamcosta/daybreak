// Names each Claude Code pane after its Claude session title.
//
// Rules:
// - A pane with no name, or with the name this mod last gave it, follows Claude's title.
// - A name you set yourself in Herdr is kept, even when Claude's auto title changes.
// - `/rename` inside Claude always wins, even over a name you set in Herdr.
//
// A tab with a single pane takes that pane's name, unless you named the tab
// yourself. A tab that gains more panes keeps the name it has.
//
// It also writes every pane's name onto its terminal as the label
// `herdr.pane_name`, so tools outside the app can read it.
//
// It has no visible UI. `mod.open` opens a short-lived launcher that starts the
// real worker as a kept, empty window, so it comes back after a restart.

import { View, div } from "gpui-kit";
import { panes, spaces, terminals, run, hc, exec, checking, props, openOverlay, closeOverlay } from "herdr";

const NAME = "claude-pane-title";
const STORE = "state.v1";
// Claude shows these before the session has a real title.
const PLACEHOLDERS = new Set(["", "Claude Code"]);
// Forget sessions not seen for this long.
const FORGET_MS = 30 * 24 * 3600 * 1000;
// A /rename can reach the title before it reaches the transcript.
const RECHECK_MS = 6000;

// Claude puts a spinner or status glyph in front of its title.
function cleanTitle(title) {
  return (title ?? "").replace(/^[\s⠀-⣿✢-✿·*·•●○◐◑◒◓]+/u, "").trim();
}

function machineOf(address) {
  const i = address.indexOf("/");
  return i < 0 ? null : address.slice(0, i);
}

async function latestCustomTitle(session, transcript, on) {
  let r;
  if (transcript) {
    r = await exec("grep", ["-F", '"custom-title"', transcript], { on });
  } else if (session) {
    r = await exec("sh", ["-c", 'cat "$HOME"/.claude/projects/*/"$1".jsonl 2>/dev/null | grep -F \'"custom-title"\'', "sh", session], { on });
  } else {
    return null;
  }
  let title = null;
  for (const line of r.stdout.split("\n")) {
    if (!line.includes('"custom-title"')) continue;
    try {
      const rec = JSON.parse(line);
      if (rec.type === "custom-title" && rec.customTitle) title = rec.customTitle;
    } catch {}
  }
  return title;
}

export default class ClaudePaneTitle extends View {
  init(_props, cx) {
    this.worker = props()?.worker === true;
    if (checking()) return;
    if (!this.worker) {
      openOverlay({ mod: NAME, props: { worker: true }, kind: "window", key: NAME, keep: true, frame: "none", at: { x: 0, y: 0 } });
      const own = props()?.overlay;
      if (own) closeOverlay(own);
      return;
    }
    try {
      this.state = JSON.parse(localStorage.getItem(STORE) ?? "{}") ?? {};
    } catch {
      this.state = {};
    }
    this.labelSent = new Map();
    this.busy = false;
    this.again = false;
  }

  render(cx) {
    if (this.worker && this.state) this.schedule(cx);
    return div().w(0).h(0);
  }

  schedule(cx) {
    if (this.busy) {
      this.again = true;
      return;
    }
    this.busy = true;
    cx.spawn(async (cx) => {
      try {
        do {
          this.again = false;
          await this.sync(cx);
        } while (this.again);
      } catch (e) {
        console.log(`${NAME}: ${e}`);
      } finally {
        this.busy = false;
      }
    });
  }

  async sync(cx) {
    const byAddress = new Map(terminals().map((t) => [t.address, t]));
    const now = Date.now();
    let changed = false;

    for (const pane of panes()) {
      if (!pane.terminal) continue;
      const term = byAddress.get(pane.terminal);
      if (!term) continue;
      await this.syncLabel(pane, term);
      if (await this.syncName(pane, term, now, cx)) changed = true;
    }

    if (this.syncTabs(now)) changed = true;

    for (const [key, entry] of Object.entries(this.state)) {
      if (now - (entry.seen ?? 0) > FORGET_MS) {
        delete this.state[key];
        changed = true;
      }
    }
    if (changed) localStorage.setItem(STORE, JSON.stringify(this.state));
  }

  async syncLabel(pane, term) {
    // A shell pane whose program left no title reports its address as its name; that's not a real name.
    const want = pane.name && pane.name !== term.address ? pane.name : "";
    const have = term.labels?.["herdr.pane_name"] ?? "";
    if (want === have) {
      this.labelSent.delete(term.address);
      return;
    }
    if (this.labelSent.get(term.address) === want) return;
    this.labelSent.set(term.address, want);
    await hc(["label", term.address, `herdr.pane_name=${want}`]);
  }

  // Returns true when the saved state changed.
  syncTabs(now) {
    const byTab = new Map();
    for (const pane of panes()) {
      const list = byTab.get(pane.tab) ?? [];
      list.push(pane);
      byTab.set(pane.tab, list);
    }
    let changed = false;
    for (const space of spaces()) {
      for (const tab of space.tabs) {
        const tabPanes = byTab.get(tab.id) ?? [];
        if (tab.panes !== 1 || tabPanes.length !== 1) continue;
        const pane = tabPanes[0];
        const want = pane.name && pane.name !== pane.terminal ? pane.name : null;
        const have = tab.named ? tab.name : null;

        const key = `t:${tab.id}`;
        let entry = this.state[key];
        if (!entry) {
          // First time we see this tab: never take over a name that already exists.
          entry = { set: null, seen: now };
          this.state[key] = entry;
          changed = true;
          if (have) continue;
        }
        if (have != null && have !== entry.set) continue; // named by the person

        if (want !== have) {
          run("tab.rename", { id: tab.id, name: want ?? "" });
          entry.set = want;
          changed = true;
        }
        if (now - (entry.seen ?? 0) > 3600 * 1000) {
          entry.seen = now;
          changed = true;
        }
      }
    }
    return changed;
  }

  // Returns true when the saved state changed.
  async syncName(pane, term, now, cx) {
    // Labels outlive Claude, so only trust them while Claude is running.
    if (pane.app !== "claude-code") return false;
    const title = cleanTitle(pane.title);
    if (PLACEHOLDERS.has(title)) return false;

    const labels = term.labels ?? {};
    const session = labels["claude.session"] ?? null;
    const key = session ? `s:${session}` : `p:${pane.pane}`;
    const name = pane.name ?? null;

    let entry = this.state[key];
    if (!entry) {
      // A new session in a pane we already know (e.g. /clear) keeps the pane's history.
      const old = Object.keys(this.state).find((k) => this.state[k].pane === pane.pane);
      if (old) {
        entry = this.state[old];
        delete this.state[old];
        this.state[key] = entry;
      }
    }

    const recheck = entry && now < (entry.recheckUntil ?? 0);
    if (entry && entry.title === title && entry.set === name && !recheck) {
      if (entry.pane !== pane.pane || now - (entry.seen ?? 0) > 3600 * 1000) {
        entry.pane = pane.pane;
        entry.seen = now;
        return true;
      }
      return false;
    }

    const titleChanged = !entry || entry.title !== title;
    const custom = titleChanged || recheck
      ? await latestCustomTitle(session, labels["claude.transcript"], machineOf(term.address))
      : entry.custom;

    if (!entry) {
      // First time we see this pane: never take over a name that already exists.
      entry = { set: null, title, custom, pane: pane.pane, seen: now };
      this.state[key] = entry;
      if (name) return true;
    }

    const renamedInClaude = custom != null && custom !== entry.custom;
    const namedByUser = name != null && name !== entry.set;

    let desired = null;
    if (renamedInClaude) desired = custom;
    else if (!namedByUser) desired = title;

    if (desired && desired !== name) {
      run("pane.rename", { pane: pane.pane, name: desired });
      entry.set = desired;
    } else if (renamedInClaude) {
      entry.set = name;
    }

    if (titleChanged && !renamedInClaude) {
      entry.recheckUntil = now + RECHECK_MS;
      cx.timer.after(2000, (cx) => this.schedule(cx));
      cx.timer.after(RECHECK_MS - 500, (cx) => this.schedule(cx));
    }

    entry.title = title;
    entry.custom = custom;
    entry.pane = pane.pane;
    entry.seen = now;
    return true;
  }
}
