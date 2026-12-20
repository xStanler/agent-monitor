# Work for a Claude Code session on a Mac

Agent Monitor was built on Windows. This is what still needs a real Mac: testing, then the iPhone app. Read `README.md` first for what the
app does. Update this file as things get done, so the next session can see where it stands.

## Ground rules

- Never add Claude or any AI as co-author or contributor: no `Co-Authored-By` line and no "Generated with" line in commits or pull requests.
- The repository is public. Commit with the owner's GitHub no-reply address, and keep private details out of it.
- Ask the owner before publishing a release, spending money, changing anything in their Apple account, or opening a port to the network.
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

## Part 1: test on the Mac

Automated on GitHub's macOS: unit tests, app start, and the floating window over a fullscreen app (shown by the shortcut's action, typed in, hidden).
Not automated there: anything behind a permission dialog. Test with version 1.3.2 or newer and write down the macOS and Ghostty versions.

- [ ] Install with the command from the README. Also update over an older version, after quitting it.
- [ ] Main window, floating window and menu bar icon appear. The icon changes when an agent needs you, in light and dark menu bars.
- [ ] `claude` in Ghostty shows up within a few seconds, and is gone soon after it exits.
- [ ] Click an agent: the right Ghostty window or tab comes to the front. Try two windows, two tabs, and two sessions in the same folder.
      Ghostty 1.3 or newer is needed. It tells terminals apart only by folder, so with two in the same folder the app can only open Ghostty itself.
- [ ] Connect Claude Code, start it again, then Allow, Deny and answer a question from the app. Leave one prompt unanswered: it must return to the terminal.
- [ ] Reply to Claude when it ends with a question. The text must arrive in the right terminal, with Polish letters, quotes and several lines intact.
- [ ] New session opens in Ghostty with the first message. Also try Terminal and iTerm2 from Settings.
- [ ] Control+Option+D and Control+Option+M with real keys, on the desktop and over a fullscreen app.
- [ ] Fullscreen on a MacBook with a camera notch. The handling in `src/foreground.js` was written without one to try it on.
- [ ] Fullscreen while an agent needs you: the small icon with the blinking dot appears at the top right, clear of the notch, and opens on hover.
- [ ] The same with a second monitor, and with the Dock set to hide.
- [ ] Settings > Accent color > Custom: the color picker opens in a sensible place, and both windows and the menu bar icon follow.
- [ ] Start at login works after a restart.
- [ ] Connect the other agents that are installed (Codex, OpenCode, Gemini CLI, Copilot CLI, Antigravity). They were tried on Windows only, and
      Antigravity never with the real program.
- [ ] A real run with subagents that start their own, and one that is sent back to work. The graph should show the nesting and "Round 2".

Terminal control has its own tests, which need someone to click the dialogs:
`TEST_TERMINALS=1 TEST_TERMINAL=ghostty node --test --test-force-exit test/posix.test.js` (also `iterm2`, `terminal`).

For a bug: reproduce it, fix the cause, add a test where one is possible, and run `npm test` and `npm run smoke`.

## Part 2: the iPhone app

**Goal, in the owner's words:** the capabilities of the floating window as an App Store app for iPhone, connected with the Claude CLI on their computer.
That computer may run Windows or macOS. Nothing has been built yet.

What it should do, smallest useful version first:

1. Pair with Agent Monitor on the computer by scanning a QR code.
2. List the agents and their subagents: state, model, context, what they are doing. Those that need you come first.
3. Allow or deny a permission prompt after seeing the full command, and answer questions.
4. Notify when an agent needs you, then a Live Activity on the Lock Screen and in the Dynamic Island.

### Limits to design around

- An iPhone app can't float over other apps. Notifications and Live Activities take that place.
- iOS suspends apps in the background, so a connection to the computer is not enough for alerts. Those go through Apple's push service, which
  needs a paid developer account and a sender. A push key must never ship inside the desktop app, so a small relay server is needed.
- Away from home the phone can't reach the computer directly. The same relay can carry messages, encrypted end to end so that it can't read them.
- Claude's own app already does much of this with [Remote Control](https://code.claude.com/docs/en/remote-control). Support for every agent is the
  main reason to build this one. Read that page first and tell the owner plainly what would be different.

### The computer's side

- `src/approvals.js` is a server on `127.0.0.1` with a secret token, made for the hooks. Leave it closed to the network.
- Add a separate server for the phone: off by default, turned on in Settings, encrypted, with one key per paired phone that can be removed there.
- What the windows get is the `state` object from `publishState()` in `src/main.js`. Deciding goes through `approvals.decide(id, decision, message)`
  and replying through the `reply:send` handler. The phone needs the same three things and nothing more: no files, no commands, no settings.
- An answer must be for the exact request that was shown. If it was already answered or ran out of time, say so on the phone.

### Order of work

1. Read the current Apple documentation for Live Activities, push, local network access and review rules. Don't rely on memory.
2. Agree on the questions below with the owner.
3. Build the phone server in Agent Monitor with tests, on a branch.
4. Build the SwiftUI app in `ios/`, on the same Wi-Fi first, with no relay. Try it in the simulator, then on the owner's iPhone.
5. Add the relay, push and the Live Activity.
6. TestFlight, then the App Store: privacy details, and a demo mode, since a reviewer has no computer running agents.

### Questions for the owner

- Is there a paid Apple developer account (99 USD a year)? Without one the app can only run on their own phone and has no push.
- Is the same Wi-Fi enough for the first version?
- Where should the relay run, and who pays for it?
- Free or paid, and in this public repository or a separate one?

## Not now

A Dynamic Island-style window on the Mac itself. The owner asked to hold off, so don't start it without a new request.
