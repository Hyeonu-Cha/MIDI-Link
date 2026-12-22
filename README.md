# MIDI-Link

[![CI](https://github.com/Hyeonu-Cha/MIDI-Link/actions/workflows/ci.yml/badge.svg)](https://github.com/Hyeonu-Cha/MIDI-Link/actions/workflows/ci.yml) [![License: MIT](https://badgen.net/static/License/MIT/yellow)](LICENSE)

A free desktop app that turns any MIDI controller into a shortcut deck. Map a key, pad, button or knob to a keyboard shortcut, an app, a URL, a text snippet, a mouse click, a system command, a script, or a sequence of these. It works offline, and your mappings stay on your computer.

- **Any MIDI device.** Keyboards, pad controllers, DJ controllers and control surfaces work without device-specific setup. MIDI-Link listens to every connected input at once.
- **Notes, CCs and program changes.** Keys and pads send notes; buttons, knobs and faders send control changes. Each can trigger its own action.
- **Profiles.** Keep a separate set of mappings for each workflow and switch between them.

Built with [Tauri 2](https://v2.tauri.app/) (Rust) and React. Runs on Windows, macOS and Linux.

## Build from source

There are no prebuilt installers yet. You need:

| | |
|---|---|
| **Rust** | stable, from [rustup.rs](https://rustup.rs/) |
| **Node.js** | 20.19+ or 22.12+ |
| **Windows** | [Microsoft C++ Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/) ("Desktop development with C++") and WebView2, which Windows 10 and 11 already include |
| **macOS** | Xcode Command Line Tools: `xcode-select --install` |
| **Debian / Ubuntu** | `sudo apt install build-essential libwebkit2gtk-4.1-dev libasound2-dev libxdo-dev librsvg2-dev` |

On other Linux distributions, install the packages from [Tauri's prerequisites](https://v2.tauri.app/start/prerequisites/) plus the ALSA and libxdo development packages.

```bash
git clone https://github.com/Hyeonu-Cha/MIDI-Link.git
cd MIDI-Link
npm install
npm run tauri dev     # run with hot reload
npm run tauri build   # build installers into src-tauri/target/release/bundle/
```

On macOS, allow Accessibility access when asked (System Settings → Privacy & Security → Accessibility). Without it, keyboard, text and mouse actions do nothing.

## Use it

1. Connect your controller and start MIDI-Link. If you plug in a device later, click **Reconnect** under **Hardware**.
2. Pick a profile under **Profile Select**. A "Default" profile is ready; **+** creates another.
3. Press the control you want to use. **Live MIDI** shows its channel, message type and number.
4. Click **New mapping**, enter that channel, message type and number, then choose an action.
5. Press the control again. Its cell lights up and the action runs.

A control change mapping runs once when the control rises to 64 or higher, and runs again only after the control drops below 64. A button fires once per press, and a knob fires once each time it is turned past halfway.

## Actions

| Action | What it does |
|---|---|
| **Keyboard Shortcut** | Presses a key combination, such as Ctrl+C or Alt+Tab |
| **Launch Application** | Starts a program, with optional arguments |
| **Open URL** | Opens a link in your default browser |
| **Type Text** | Types a text snippet |
| **Mouse Click** | Clicks at a screen position you pick |
| **System Command** | Media, volume, power, window and clipboard commands (see below) |
| **Script Execution** | Runs PowerShell or CMD on Windows, Bash on macOS and Linux. A script still running after 30 seconds is stopped |
| **Macro** | Tick **Enable macro sequence** to run more steps after the main action, each after a delay you set. A step can be a keyboard shortcut, text, a URL, an app or a system command |

System commands by platform:

| Command | Windows | macOS | Linux |
|---|:-:|:-:|:-:|
| Volume up / down, mute, play/pause, next / previous track | ✓ | ✓ | ✓ |
| Sleep, lock, shut down, restart | ✓ | ✓ | ✓ |
| Copy, paste | ✓ | ✓ | ✓ |
| Minimize, maximize, close window, switch desktop, task view, screenshot, brightness | ✓ | ✓ | |

Shut down and restart run immediately, without asking for confirmation. Scripts and launched apps run with your account's permissions.

Profiles are saved as JSON files in the `profiles` folder of the app's data directory:

- **Windows:** `%APPDATA%\com.midi-link.app`
- **macOS:** `~/Library/Application Support/com.midi-link.app`
- **Linux:** `~/.local/share/com.midi-link.app`

## Not built yet

- **Learn mode:** press a control to fill in the mapping
- **Profile import / export and switching profiles by active app:** the backend exists, but there's no UI yet
- **Velocity-sensitive actions** and continuous control from faders and knobs
- **LED feedback** to the controller
- **Window, desktop, brightness and screenshot commands on Linux**

## Development

| Command | Runs |
|---|---|
| `npm test` | Unit and component tests (Vitest) |
| `npm run test:ui` | UI tests in a browser against a mocked backend (Playwright). Run `npx playwright install chromium` once first |
| `cargo test` in `src-tauri` | Rust tests. Run `npm run build` first: Tauri embeds `dist/` when it compiles |

CI runs the frontend and Rust tests on every pull request. Issues and pull requests are welcome.

## License

[MIT](LICENSE)
