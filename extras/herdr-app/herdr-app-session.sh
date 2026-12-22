#!/bin/sh
# SessionStart hook: tags the Herdr app (herdr-core) terminal running this
# Claude with its session, so other tools can map terminals to sessions.
# Kept separate from herdr-agent-state.sh because herdr overwrites that file.

# Only app terminals set HC_TERMINAL_ID. Inside a TUI pane the TUI hook owns it,
# even if the TUI itself was started from an app terminal.
[ -n "${HC_TERMINAL_ID:-}" ] || { cat >/dev/null 2>&1; exit 0; }
[ -z "${HERDR_PANE_ID:-}" ] || { cat >/dev/null 2>&1; exit 0; }
command -v python3 >/dev/null 2>&1 || { cat >/dev/null 2>&1; exit 0; }

python3 -I - 3<&0 <<'PY' >/dev/null 2>&1
import json, os, shutil, subprocess

try:
    data = json.load(os.fdopen(3, encoding="utf-8"))
except Exception:
    raise SystemExit(0)

if data.get("hook_event_name") != "SessionStart" or data.get("agent_id"):
    raise SystemExit(0)
session = data.get("session_id")
if not isinstance(session, str) or not session:
    raise SystemExit(0)

labels = [f"claude.session={session}"]
for key, field in (("claude.cwd", "cwd"), ("claude.transcript", "transcript_path")):
    value = data.get(field)
    if isinstance(value, str) and value:
        labels.append(f"{key}={value}")

hc = shutil.which("hc") or os.path.expanduser("~/.local/bin/hc")
terminal = os.environ["HC_TERMINAL_ID"]

def ps(pid, field):
    r = subprocess.run(["ps", "-o", field + "=", "-p", str(pid)],
                       capture_output=True, text=True, timeout=2)
    return r.stdout.strip()

# Tag the terminal only for the Claude that is its main program. A Claude run
# by a script in the pane (or by an app started from it) inherits
# HC_TERMINAL_ID but must not claim the pane.
owner, pid = None, os.getpid()
for _ in range(16):
    pid = ps(pid, "ppid")
    if not pid.isdigit() or int(pid) <= 1:
        break
    args = ps(pid, "args").split()
    if args and os.path.basename(args[0]) == "claude":
        owner = int(pid)
        if "-p" in args or "--print" in args:
            raise SystemExit(0)
        break
if owner is None:
    raise SystemExit(0)

# Right after a terminal starts, herdr-core may not know its foreground
# program yet and reports none. Wait for it in a child, so Claude's startup
# doesn't wait on this hook.
if os.fork():
    raise SystemExit(0)
os.setsid()

import time
foreground = None
for _ in range(20):
    try:
        info = json.loads(subprocess.run([hc, "get", terminal, "--json"], capture_output=True,
                                         text=True, timeout=3).stdout)
    except Exception:
        raise SystemExit(0)
    foreground = (info.get("foreground") or {}).get("pid")
    if foreground is not None:
        break
    time.sleep(0.25)
if foreground != owner:
    raise SystemExit(0)

try:
    subprocess.run([hc, "label", terminal, *labels],
                   stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                   stderr=subprocess.DEVNULL, timeout=3)
except Exception:
    pass
PY
exit 0
