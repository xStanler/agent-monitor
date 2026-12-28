# Work for a Claude Code session on a Mac

Agent Monitor was built on Windows. This is what still needs testing on a real Mac. Read `README.md` first for what the
app does. Update this file as things get done, so the next session can see where it stands.

## Ground rules

- Never add Claude or any AI as co-author or contributor: no `Co-Authored-By` line and no "Generated with" line in commits or pull requests.
- The repository is public. Commit with the owner's GitHub no-reply address, and keep private details out of it.
- Ask the owner before publishing a release or spending money.
- Nothing may be allowed or denied for an agent without the user's click.
- Orange (the accent color) is only for "needs you" and the main button. Keep the rest quiet.
- macOS permission dialogs need a person to click. Say which dialog will appear and why before triggering it.

## Setup

```sh
git clone https://github.com/xStanler/agent-monitor && cd agent-monitor
npm install
npm test
npx electron test/fullscreen-mac.js   # puts a test window in fullscreen for a few seconds
npm start                             # quit the installed Agent Monitor first, only one can run
```

The Mac parts are in `src/platform/mac.js` (find, focus and type into terminals), `src/platform/terminals.js` (new sessions),
`src/foreground.js` (which app is in front, fullscreen) and `src/main.js` (windows, shortcuts, tray).

## Test on the Mac

Automated on GitHub's macOS: unit tests, app start, and the floating window over a fullscreen app (shown by the shortcut's action, typed in, hidden).
Not automated there: anything behind a permission dialog. Test with version 1.3.2 or newer and write down the macOS and Ghostty versions.

- [ ] Install with the command from the README. Also update over an older version, after quitting it.
- [ ] Main window, floating window and menu bar icon appear. The icon changes when an agent needs you, in light and dark menu bars.
- [ ] `claude` in Ghostty shows up within a few seconds, and is gone soon after it exits.
- [ ] Click an agent: the right Ghostty window or tab comes to the front. Try two windows, two tabs, and two sessions in the same folder.
      Ghostty 1.3 or newer is needed. It tells terminals apart only by folder and title. With several in the same folder the app picks the one titled with the session's name;
      if two have the same title it can only open Ghostty itself.
- [ ] Connect Claude Code, start it again, then Allow, Deny and answer a question from the app. Leave one prompt unanswered: it must return to the terminal.
- [ ] Reply to Claude when it ends with a question. The text must arrive in the right terminal, with Polish letters, quotes and several lines intact.
- [ ] New session opens in Ghostty with the first message. Also try Terminal and iTerm2 from Settings.
- [ ] Control+Option+D and Control+Option+M with real keys, on the desktop and over a fullscreen app.
- [x] Fullscreen on a MacBook with a camera notch (MacBook Air, macOS 26.7.3, notch 32 pt). Fullscreen is detected. macOS pushed the floating
      window below the notch, out of line with the app's hover zones. Now `foreground.js` reports `notch` and `main.js` places the window
      12 pt below it. `test/fullscreen-mac.js` checks this when there is a notch.
- [ ] Fullscreen while an agent needs you: the small icon with the blinking dot appears at the top right, clear of the notch, and opens on hover.
      On a Mac with a notch this is the island's job unless it is turned off in Settings.
- [ ] The island (Mac with a notch): the collapsed shape meets the top of the screen and hugs the notch, hover opens it, moving away
      closes it, and the menu bar items beside it still take clicks. Answer a permission prompt and type a reply in it. Try it
      over a fullscreen app, with an external monitor as the main screen (then the corner window is used), and with the island
      turned off in Settings. `ISLAND=1` and `ISLAND=0` run `test/fullscreen-mac.js` for each.
- [ ] The same with a second monitor, and with the Dock set to hide.
- [ ] Settings > Accent color > Custom: the color picker opens in a sensible place, and both windows and the menu bar icon follow.
- [ ] Start at login works after a restart.
- [ ] Connect the other agents that are installed (Codex, OpenCode, Gemini CLI, Copilot CLI, Antigravity). They were tried on Windows only, and
      Antigravity never with the real program.
- [ ] A real run with subagents that start their own, and one that is sent back to work. The graph should show the nesting and "Round 2".

Terminal control has its own tests, which need someone to click the dialogs:
`TEST_TERMINALS=1 TEST_TERMINAL=ghostty node --test --test-force-exit test/posix.test.js` (also `iterm2`, `terminal`).

For a bug: reproduce it, fix the cause, add a test where one is possible, and run `npm test` and `npm run smoke`.

## Not now

Don't start these without a new request from the owner:

- The iPhone app. Dropped for now. Notes on how it could work are in this file's history (commit 344972e).
