# Agent Monitor

[![Release](https://img.shields.io/github/v/release/xStanler/agent-monitor)](https://github.com/xStanler/agent-monitor/releases/latest)
[![Tests](https://github.com/xStanler/agent-monitor/actions/workflows/ci.yml/badge.svg)](https://github.com/xStanler/agent-monitor/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

See every coding agent running in your terminals in one window, and answer the ones that need you without switching.
It works with Claude Code, Codex, OpenCode, Gemini CLI, Copilot CLI and other command line agents, on Windows, macOS and Linux.

[Website](https://xstanler.github.io/agent-monitor/) | [Download](https://github.com/xStanler/agent-monitor/releases/latest) | [Report a problem](https://github.com/xStanler/agent-monitor/issues)

![Main window with five agents, one of them asking for permission](docs/main.png)

<img src="docs/floating.png" alt="Floating window with a command from Codex to allow or deny" width="320">

## Install

**Windows**, in PowerShell:

```powershell
irm https://xstanler.github.io/agent-monitor/install.ps1 | iex
```

**macOS and Linux**:

```sh
curl -fsSL https://xstanler.github.io/agent-monitor/install.sh | sh
```

The script downloads the newest version, checks it against its SHA-256 sum and installs it. Run it again to update; the app
does not update itself.

Or download a file from [Releases](https://github.com/xStanler/agent-monitor/releases/latest). The app is not signed with a paid
certificate, so Windows and macOS warn you the first time:

| System | File | First start |
|---|---|---|
| Windows 10/11 | `AgentMonitor-Setup-…-x64.exe` | In the SmartScreen warning: More info, then Run anyway |
| macOS, Apple silicon | `AgentMonitor-…-mac-arm64.dmg` | Open it once, then System Settings > Privacy & Security > Open Anyway |
| macOS, Intel | `AgentMonitor-…-mac-x64.dmg` | Same as above |
| Linux, x64 | `.deb`, `.AppImage` or `.tar.gz` | Ubuntu 24.04 and newer: use the `.deb`. AppImage: make it executable first (`chmod +x`) |

## Getting started

1. Open Agent Monitor. Agents already running in a terminal appear by themselves.
2. Press **Connect** for Claude Code at the top of the main window, to answer its prompts and see your plan limits.
3. For Codex, OpenCode, Gemini CLI, Copilot CLI or Antigravity, open **Settings > Other agents** and press **Connect**.
   Then start the agent again.

Codex asks you to trust the new hooks the next time it starts. OpenCode's first start after connecting can take up to a minute.

## Supported agents

| | Claude Code | Codex, OpenCode | Gemini CLI, Copilot CLI, Antigravity | Others |
|---|---|---|---|---|
| See that it runs, open its terminal, start it | yes | yes | yes | yes |
| What it is doing, notifications | yes | connected | connected | no |
| Allow or deny from the app | connected | connected | in its terminal | no |
| Answer its questions from the app | connected | OpenCode only | in its terminal | no |
| Context and tokens, reply when it is idle | yes | no | no | no |
| Plan limits | connected | no | no | no |

*Connected* means after you press Connect.

Others found by the name of their program: Cursor CLI, Aider, Amp, goose, Qwen Code, Crush, Droid, Kiro CLI, Cline, Kimi Code
and Auggie. Add the command of any other agent in Settings. One-off runs such as `codex exec`, servers, editor extensions and
agents started by another agent are left out.

How far this is tested: the connections were tried on Windows with Codex 0.179, OpenCode 1.19, Gemini CLI 0.74 and Copilot CLI
1.0.129. The plugin is for OpenCode 1. Antigravity follows its documentation, has not been tried with the real program, and does
not show permission prompts yet. The agents under Others have not been run one by one, so please
[report](https://github.com/xStanler/agent-monitor/issues) one that is missed.

## Using it

### Floating window

- Lists your agents and their running subagents, each under the one that started it. The agents that need you come first.
- A permission prompt shows the full command with **Allow**, **Deny** and **Terminal** (answer it there instead).
- A question shows its options and a field for your own answer.
- When Claude Code ends its turn with a question, you can write a reply. It is typed into its terminal, together with any
  text already half-typed there.
- Click an agent to bring its terminal to the front. Right-click to open it in the main window.
- Behind a maximized or fullscreen app the window hides. When an agent needs you, a small icon with a blinking dot appears at the
  top right. Clicks pass through it. Hover over it, or rest the cursor on the right screen edge, to open the window.
- Besides the agents in your terminals it lists Claude Code's background sessions (`claude --bg`), your cloud sessions
  from claude.ai/code and Remote Control sessions of your other computers, each marked with where it runs. A click opens
  a background session in a terminal and the others in the browser. The cloud list comes from claude.ai with the sign-in
  Claude Code keeps; it is only read, never refreshed. Settings > Claude Code can turn this off.
- On a MacBook with a camera notch the window grows out of the notch instead. Right of the notch you see the app mark and how
  many agents run, or a blinking dot when one needs you; when a menu bar icon is already there, only the notch is used.
  Hover over the notch or that part to open the list. It stays there over fullscreen apps
  too. Settings > Floating window turns this off.

### Main window

- **Home**: today's usage, charts with the tokens used each day of the last 30 and each month of all time, and all-time totals by project, model, session and tool. This counts Claude Code only.
  It adds your cloud sessions' tokens (each on the day it was last active), and the plan limits come from your Claude account,
  falling back to the status line. To count your other computers, choose the same synced folder (Dropbox, OneDrive, iCloud Drive)
  in Settings on each. Projects, sessions and tools stay per computer.
- **An agent**: what it is doing and its recent activity. For Claude Code also context, tokens and a live tree of its subagents
  and the subagents they start. Background sessions (`claude --bg`) are listed under the session with a terminal in the same repository, worktrees included, behind a ☰ button, in the floating window too. A reply to an idle one is sent through `claude attach` (macOS, Linux). That session's page draws them in one tree, left to right: the session, its background sessions, and the subagents of each. A card that can be answered has a Reply button; permission prompts and questions show at once. One that is sent back to work after finishing, as in a loop, shows which round it is in.
- **History**: every past Claude Code session on this computer, by the day it was last active, with its folder, model, tokens, tool calls and
  subagents. Search it or pick a project. Running sessions are left out; they are in the sidebar.
- **Memory**: if your agents keep notes in an Obsidian vault, the notes and their links as a graph, for all projects or one. Pick a session
  to see which notes it read or changed (Claude Code only). An agent's page shows only the notes it used. Decisions, log entries and lessons
  each have their own color. Click a note to read it or
  open it in Obsidian. The vault is found by itself, or choose its folder in Settings. Projects are folders in `Projects/` with an
  `Overview.md`, whose `repo:` line says which code folder they belong to.
- **New session**: pick an agent and a folder, and it opens in your own terminal. Claude Code, Codex, Gemini CLI, Copilot CLI,
  OpenCode and Qwen Code can also start with a first message. Windows uses Windows Terminal with its default profile. macOS and Linux
  use Ghostty if installed, or the terminal you pick in Settings.

### Accent color

Settings > Accent color: orange, blue, pastel blue, red, or any color you pick. It marks what needs you and the main buttons, in
both windows and in the tray icon. A color too dark to read is lightened a little.

### Shortcuts

| Keys | |
|---|---|
| Ctrl+Alt+D | Show or hide the floating window |
| Ctrl+Alt+M | Open or hide the main window |

Both can be changed in Settings. The app starts when you log in, which you can turn off there too. Closing the main window keeps it
running; quit from the tray menu.

## What works on which system

| | Windows | macOS | Linux |
|---|---|---|---|
| Agents, usage, notifications | yes | yes | yes |
| Answering prompts and questions | yes | yes | yes |
| Hiding behind fullscreen apps | yes | yes | X11 with `xprop` and `xwininfo`; not Wayland |
| Opening an agent's terminal | Windows Terminal, VS Code (window only) | Ghostty 1.3+, iTerm2, Terminal; other apps are only brought forward | X11 with `wmctrl` or `xdotool`; not Wayland |
| Typing a reply to idle Claude Code | yes | Ghostty 1.3+, iTerm2, Terminal, tmux, WezTerm, kitty* | tmux, WezTerm, kitty* |

\* kitty needs `allow_remote_control` and `listen_on` in its config.

macOS and Linux support is new and has had little testing. Please
[report problems](https://github.com/xStanler/agent-monitor/issues). macOS asks once for permission to control your terminal.

## Privacy and what it changes

The app has no account and no tracking. Its only internet requests go to Anthropic, with the sign-in Claude Code keeps: the list of
cloud sessions and your plan limits. Both are on by default and can be turned off in Settings. It writes to a synced folder only
if you choose one: token and activity counts, model names, the computer's name and system.

It reads Claude Code's session files in `~/.claude` (or
`CLAUDE_CONFIG_DIR`) and the list of running programs. If you have a memory vault,
it reads the notes in it and never changes them. Connected agents report to it through a local connection that needs a secret token.

Nothing is allowed or denied without your click. If the app isn't running, or you don't answer within 90 seconds (Settings), the
agent shows its own prompt. OpenCode shows its prompt right away, and the first answer counts.

Connect changes these files, and Disconnect takes out only what was added. Files that already exist are backed up before an edit.

| Agent | File |
|---|---|
| Claude Code | `~/.claude/settings.json`: a status line and a permission hook. Your own status line is not replaced. To see plan limits with it (macOS, Linux), press **Show plan limits, keep my status line** in Settings: the app's runs first and then yours, and Disconnect puts yours back |
| Codex | `~/.codex/hooks.json` |
| Gemini CLI | `~/.gemini/settings.json` |
| Antigravity | `~/.gemini/config/hooks.json` |
| Copilot CLI | `~/.copilot/hooks/agent-monitor.json` |
| OpenCode | `~/.config/opencode/plugins/agent-monitor.js`, and `.npmrc` in `~/.config/opencode` with `audit=false` if there is none, because OpenCode can hang on npm's audit |

The app's own scripts are in `~/.claude/agent-dock`.

## Uninstall

Press **Disconnect** for each connected agent in Settings first. Then remove the app: in Windows Settings > Apps, by deleting it from
Applications on macOS, with `sudo apt remove agent-monitor` for the `.deb`, or by deleting the AppImage.

## Common questions

**An agent is missing.** It has to run in a terminal. If it isn't in the list above, add its command in Settings.

**It only says "Running".** Connect that agent in Settings, then start it again.

**Context % looks wrong.** Until Claude Code is connected it is measured against 200k tokens, or 1M when a session goes past that.
Connected, the app uses the exact size.

## Development

```sh
npm install
npm start
npm test            # unit tests
npm run smoke       # starts the app hidden and checks for errors
npm run dist        # builds the installers for your system into dist/
```

Plain JavaScript on Electron, with no native modules. `npx electron tools/make-icons.js` redraws the icons.
Pushing a tag such as `v1.0.0` builds all systems on GitHub and creates a draft release.

Agent Monitor is an independent project, not made or endorsed by the makers of these agents.

## License

[MIT](LICENSE)
