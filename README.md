# Agent Monitor

See what your Claude Code agents and subagents are doing, and answer them, without switching terminals.
For Windows, macOS and Linux.

![Main window](docs/main.png)

<img src="docs/floating.png" alt="Floating window" width="320">

## Install

Download the file for your system from [Releases](https://github.com/xStanler/agent-monitor/releases).
The apps are not signed with a paid certificate, so Windows and macOS warn you the first time.

| System | File | First start |
|---|---|---|
| Windows 10/11 | `AgentMonitor-Setup-…-x64.exe` | In the SmartScreen warning: More info, then Run anyway |
| macOS, Apple silicon | `AgentMonitor-…-mac-arm64.dmg` | Open it once, then System Settings > Privacy & Security > Open Anyway |
| macOS, Intel | `AgentMonitor-…-mac-x64.dmg` | Same as above |
| Linux | `.deb`, `.AppImage` or `.tar.gz` | Ubuntu 24.04 and newer: use the `.deb`. AppImage: make it executable first (`chmod +x`) |

Then press **Connect** in the app. This adds a status line and a permission hook to Claude Code's
`settings.json`, after saving a backup. You can disconnect in Settings. Without it you still see your agents,
but can't answer permission prompts or see plan limits. Your own status line is never replaced.

## Floating window

- A list of agents with their running subagents: model, current tool, and how full the context is.
- Agents that need you come first. Answer right there:
  - permission prompts: the full command with Allow, Deny, or Terminal (answer in the terminal instead)
  - Claude's questions: pick an option or write your own answer
  - an agent that finished its turn with a question: write a reply, which is typed into its terminal
    (text already half-typed there is sent along with it)
- Click an agent or one of its subagents to bring its terminal to the front. Right-click to open it in the main window.
- Behind a maximized or fullscreen app it hides and takes no input. When an agent needs you, a small icon
  with a blinking dot appears at the top right. Clicks pass through it; hover over it to open the window.
  You can also rest the cursor on the right screen edge, or press Ctrl+Alt+D.
- Click its title, or press Ctrl+Alt+M anywhere, to open the main window. Both shortcuts can be changed in Settings.

## Main window

- Home: today's usage, tokens per day, and all-time totals by project, model, session and tool. All-time counts
  the transcripts on this computer. Totals of transcripts Claude Code deletes later are kept.
- New session (also in the tray menu): write the first message, pick a folder, and Claude opens in a new window
  of your own terminal. On Windows that is Windows Terminal with its default profile. On macOS and Linux it is
  Ghostty if installed, or the terminal you pick in Settings.
- Click an agent or subagent for what it is doing, its context, tokens, task and recent activity, with a live
  graph of its running subagents. An idle agent has a reply box there.

The app starts when you log in (floating window and tray icon only; turn it off in Settings). Closing the main
window keeps it running. Quit from the tray menu.

## What works where

| | Windows | macOS | Linux |
|---|---|---|---|
| Agents, stats, notifications | yes | yes | yes |
| Answering prompts and questions | yes | yes | yes |
| Hiding behind fullscreen apps | yes | yes | X11 with `xprop` and `xwininfo`; not Wayland |
| Opening an agent's terminal | Windows Terminal, VS Code (window only) | Ghostty 1.3+, iTerm2, Terminal; other apps are only brought forward | X11 with `wmctrl` or `xdotool`; not Wayland |
| Typing a reply to an idle agent | yes | Ghostty 1.3+, iTerm2, Terminal, tmux, WezTerm, kitty* | tmux, WezTerm, kitty* |

\* kitty needs `allow_remote_control` and `listen_on` in its config.

macOS and Linux support is new and has had little testing. Please
[report problems](https://github.com/xStanler/agent-monitor/issues). macOS asks once for permission to control your terminal.

## Privacy

Everything is read from `~/.claude` (or `CLAUDE_CONFIG_DIR`) on your computer. The app sends nothing anywhere.
It reads session files and transcripts for status and token counts. Its own files are in `~/.claude/agent-dock`.

Permission prompts reach the app through a local connection that only programs with its secret token can use.
If the app isn't running, or you don't answer within 90 seconds (Settings), the normal prompt appears in the terminal.

Context % is measured against 200k tokens, or 1M when a session goes past that. With Connect on, it uses the exact size.

## Development

    npm install
    npm start
    npm test            unit tests
    npm run smoke       starts the app hidden and checks for errors
    npm run dist        builds the installers for your system into dist/

It is plain JavaScript on Electron, with no native modules. `npx electron tools/make-icons.js` redraws the icons.
Pushing a tag such as `v1.0.0` builds all systems on GitHub and creates a draft release.

Agent Monitor is an independent project, not made or endorsed by Anthropic.

## License

[MIT](LICENSE)
