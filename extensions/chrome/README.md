# Daybreak Board for Chrome

A small Chrome extension. It tells Daybreak which tab you are looking at, so the Board knows what you work on. It only talks to Daybreak on this Mac (`127.0.0.1`), and it never sends incognito tabs.

## Load it

1. Open `chrome://extensions` in Chrome.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and pick this folder (`extensions/chrome` in the Daybreak repo).
4. The extension's options open when you click its icon (pin it from the puzzle-piece menu), or from **Details → Extension options**.

## Connect it to Daybreak

1. In Daybreak, open **Board settings** and copy the **Chrome token**. Daybreak makes it the first time the Board starts.
2. Paste it in the extension's options and click **Save and test**.
3. You should see "Saved. Daybreak can see your tabs now." The Chrome input in the Board's sidebar turns live once you switch tabs.

Leave the port as it is (47613), unless you changed the Chrome port in Board settings.

## What it sends

The active tab of the focused Chrome window, each time you switch tabs or windows, or the tab's address or title changes: its tab id, window id, address and title. Nothing else, and nothing from incognito windows. If Daybreak isn't running, it says nothing and tries again on the next change.

It also checks in every 5 minutes, with the current tab if a Chrome window is focused. So Daybreak knows the extension is there after a restart, or while you stay on one tab. Daybreak passes on a tab only when it changed.

## After changing the code

Click the reload arrow on the extension's card in `chrome://extensions`.
