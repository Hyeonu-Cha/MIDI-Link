use serde::{Deserialize, Serialize};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use enigo::{Enigo, Key, Button, Direction, Settings, Coordinate, Keyboard, Mouse};
use log::{info, warn};
use crate::midi::TriggerType;

type ActionResult<T = ()> = Result<T, Box<dyn std::error::Error>>;

const SCRIPT_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ActionMapping {
    pub id: String,
    pub name: String,
    pub midi_channel: u8,
    pub midi_note_or_cc: u8,
    /// Profiles saved before this field existed load as `Note`.
    #[serde(default)]
    pub trigger_type: TriggerType,
    pub action: Action,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub enum Action {
    KeyboardShortcut {
        keys: Vec<String>,
        modifiers: Vec<String>,
    },
    LaunchApplication {
        path: String,
        args: Vec<String>,
    },
    OpenUrl {
        url: String,
    },
    TypeText {
        text: String,
    },
    MouseClick {
        button: String, // "left", "right", "middle"
        x: i32,
        y: i32,
    },
    SystemCommand {
        command_type: SystemCommandType,
    },
    MultiStepMacro {
        steps: Vec<MacroStep>,
    },
    ScriptExecution {
        script_type: ScriptType,
        content: String,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MacroStep {
    pub action: Box<Action>,
    pub delay_ms: u64, // Delay before this step in milliseconds
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub enum ScriptType {
    PowerShell,
    Bash,
    Cmd,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum SystemCommandType {
    VolumeUp,
    VolumeDown,
    Mute,
    PlayPause,
    NextTrack,
    PreviousTrack,
    BrightnessUp,
    BrightnessDown,
    Sleep,
    Lock,
    MinimizeWindow,
    MaximizeWindow,
    CloseWindow,
    SwitchDesktop,
    TaskView,
    Screenshot,
    ClipboardCopy,
    ClipboardPaste,
    #[serde(other)]
    Unsupported,
}

impl Action {
    /// Actions that can block for a long time and so must not run on the MIDI thread.
    pub fn is_slow(&self) -> bool {
        matches!(self, Action::MultiStepMacro { .. } | Action::ScriptExecution { .. })
    }
}

/// Executes actions. Enigo is created on first use, so a missing OS permission
/// surfaces as an action error (and is retried) instead of crashing at startup.
/// The lock is held per input operation, never across scripts or macro delays.
#[derive(Default)]
pub struct ActionEngine {
    enigo: Mutex<Option<Enigo>>,
}

impl ActionEngine {
    fn with_enigo<T>(&self, f: impl FnOnce(&mut Enigo) -> ActionResult<T>) -> ActionResult<T> {
        let mut guard = self.enigo.lock().map_err(|e| e.to_string())?;
        if guard.is_none() {
            *guard = Some(Enigo::new(&Settings::default())
                .map_err(|e| format!("Input simulation unavailable: {}", e))?);
        }
        f(guard.as_mut().expect("initialized above"))
    }

    pub fn execute_action(&self, action: &Action) -> ActionResult {
        match action {
            Action::KeyboardShortcut { keys, modifiers } => self.execute_keyboard_shortcut(keys, modifiers),
            Action::LaunchApplication { path, args } => execute_launch_application(path, args),
            Action::OpenUrl { url } => execute_open_url(url),
            Action::TypeText { text } => {
                // Never log the text itself: it may be a password.
                info!("Typing text ({} chars)", text.chars().count());
                self.with_enigo(|enigo| Ok(enigo.text(text)?))
            }
            Action::MouseClick { button, x, y } => self.execute_mouse_click(button, *x, *y),
            Action::SystemCommand { command_type } => self.execute_system_command(command_type),
            Action::MultiStepMacro { steps } => {
                for step in steps {
                    if step.delay_ms > 0 {
                        std::thread::sleep(Duration::from_millis(step.delay_ms));
                    }
                    self.execute_action(&step.action)?;
                }
                Ok(())
            }
            Action::ScriptExecution { script_type, content } => {
                execute_script(script_type, content, SCRIPT_TIMEOUT)
            }
        }
    }

    /// Current cursor position, in the same coordinates `MouseClick` uses.
    pub fn cursor_position(&self) -> ActionResult<(i32, i32)> {
        self.with_enigo(|enigo| Ok(enigo.location()?))
    }

    /// Holds `modifiers`, clicks each of `keys`, then always releases the modifiers.
    fn chord(&self, modifiers: &[Key], keys: &[Key]) -> ActionResult {
        self.with_enigo(|enigo| {
            let mut result = Ok(());
            for key in modifiers {
                result = result.and_then(|_| enigo.key(*key, Direction::Press));
            }
            for key in keys {
                result = result.and_then(|_| enigo.key(*key, Direction::Click));
            }
            for key in modifiers.iter().rev() {
                let released = enigo.key(*key, Direction::Release);
                result = result.and(released);
            }
            Ok(result?)
        })
    }

    fn execute_keyboard_shortcut(&self, keys: &[String], modifiers: &[String]) -> ActionResult {
        info!("Executing keyboard shortcut: keys={:?}, modifiers={:?}", keys, modifiers);
        let modifiers = modifiers.iter()
            .map(|m| string_to_modifier(m).ok_or_else(|| format!("Unsupported modifier: {}", m)))
            .collect::<Result<Vec<_>, _>>()?;
        let keys = keys.iter()
            .map(|k| string_to_key(k).ok_or_else(|| format!("Unsupported key: {}", k)))
            .collect::<Result<Vec<_>, _>>()?;
        self.chord(&modifiers, &keys)
    }

    fn execute_mouse_click(&self, button: &str, x: i32, y: i32) -> ActionResult {
        info!("Executing mouse click: button={}, x={}, y={}", button, x, y);
        let button = match button {
            "left" => Button::Left,
            "right" => Button::Right,
            "middle" => Button::Middle,
            _ => return Err("Invalid mouse button".into()),
        };
        self.with_enigo(|enigo| {
            enigo.move_mouse(x, y, Coordinate::Abs)?;
            Ok(enigo.button(button, Direction::Click)?)
        })
    }

    fn execute_system_command(&self, command_type: &SystemCommandType) -> ActionResult {
        use SystemCommandType::*;
        info!("Executing system command: {:?}", command_type);

        // Commands that behave the same everywhere.
        match command_type {
            Unsupported => return Err("This system command is no longer supported".into()),
            VolumeUp => return self.chord(&[], &[Key::VolumeUp]),
            VolumeDown => return self.chord(&[], &[Key::VolumeDown]),
            Mute => return self.chord(&[], &[Key::VolumeMute]),
            PlayPause => return self.chord(&[], &[Key::MediaPlayPause]),
            NextTrack => return self.chord(&[], &[Key::MediaNextTrack]),
            PreviousTrack => return self.chord(&[], &[Key::MediaPrevTrack]),
            _ => {}
        }

        #[cfg(target_os = "windows")]
        match command_type {
            Sleep => spawn("rundll32.exe", &["powrprof.dll,SetSuspendState", "0,1,0"]),
            Lock => spawn("rundll32.exe", &["user32.dll,LockWorkStation"]),
            MinimizeWindow => self.chord(&[Key::Meta], &[Key::DownArrow]),
            MaximizeWindow => self.chord(&[Key::Meta], &[Key::UpArrow]),
            CloseWindow => self.chord(&[Key::Alt], &[Key::F4]),
            SwitchDesktop => self.chord(&[Key::Meta, Key::Control], &[Key::RightArrow]),
            TaskView => self.chord(&[Key::Meta], &[Key::Tab]),
            Screenshot => self.chord(&[Key::Meta, Key::Shift], &[Key::Unicode('s')]),
            ClipboardCopy => self.chord(&[Key::Control], &[Key::Unicode('c')]),
            ClipboardPaste => self.chord(&[Key::Control], &[Key::Unicode('v')]),
            other => Err(format!("{:?} is not supported on Windows", other).into()),
        }

        #[cfg(target_os = "macos")]
        match command_type {
            BrightnessUp => self.chord(&[], &[Key::F2]),
            BrightnessDown => self.chord(&[], &[Key::F1]),
            Sleep => spawn("pmset", &["sleepnow"]),
            Lock => self.chord(&[Key::Control, Key::Meta], &[Key::Unicode('q')]),
            MinimizeWindow => self.chord(&[Key::Meta], &[Key::Unicode('m')]),
            MaximizeWindow => self.chord(&[Key::Control, Key::Meta], &[Key::Unicode('f')]),
            CloseWindow => self.chord(&[Key::Meta], &[Key::Unicode('w')]),
            SwitchDesktop => self.chord(&[Key::Control], &[Key::RightArrow]),
            TaskView => self.chord(&[Key::Meta], &[Key::Tab]),
            Screenshot => self.chord(&[Key::Meta, Key::Shift], &[Key::Unicode('4')]),
            ClipboardCopy => self.chord(&[Key::Meta], &[Key::Unicode('c')]),
            ClipboardPaste => self.chord(&[Key::Meta], &[Key::Unicode('v')]),
            other => Err(format!("{:?} is not supported on macOS", other).into()),
        }

        // Window, desktop, brightness and screenshot shortcuts differ per desktop
        // environment, so report them as unsupported rather than silently doing nothing.
        #[cfg(target_os = "linux")]
        match command_type {
            Sleep => spawn("systemctl", &["suspend"]),
            Lock => spawn("xdg-screensaver", &["lock"]),
            ClipboardCopy => self.chord(&[Key::Control], &[Key::Unicode('c')]),
            ClipboardPaste => self.chord(&[Key::Control], &[Key::Unicode('v')]),
            other => Err(format!("{:?} is not supported on Linux", other).into()),
        }
    }
}

fn spawn(program: &str, args: &[&str]) -> ActionResult {
    Command::new(program).args(args).spawn()
        .map_err(|e| format!("Failed to run {}: {}", program, e))?;
    Ok(())
}

#[cfg(any(target_os = "macos", test))]
fn is_macos_app_bundle(path: &std::path::Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("app"))
        && path.is_dir()
}

fn execute_launch_application(path: &str, args: &[String]) -> ActionResult {
    // Arguments may contain secrets, so only the count is logged.
    info!("Launching application: {} ({} args)", path, args.len());
    let target = std::path::Path::new(path);

    #[cfg(target_os = "macos")]
    if is_macos_app_bundle(target) {
        let mut cmd = Command::new("open");
        cmd.arg("-a").arg(target);
        if !args.is_empty() {
            cmd.arg("--args").args(args);
        }
        cmd.spawn()
            .map_err(|e| format!("Failed to launch application '{}': {}", path, e))?;
        return Ok(());
    }

    if !target.is_file() {
        return Err(format!("Application not found: {}", path).into());
    }
    Command::new(target).args(args).spawn()
        .map_err(|e| format!("Failed to launch application '{}': {}", path, e))?;
    Ok(())
}

fn validate_url(url: &str) -> Result<&str, String> {
    let url = url.trim();
    let lower = url.to_ascii_lowercase();
    if !["http://", "https://", "mailto:"].iter().any(|scheme| lower.starts_with(scheme)) {
        return Err(format!("Only http://, https:// and mailto: URLs are allowed: {}", url));
    }
    if url.chars().any(char::is_control) {
        return Err("URL contains control characters".to_string());
    }
    Ok(url)
}

fn execute_open_url(url: &str) -> ActionResult {
    let url = validate_url(url)?;
    // The opener plugin does not go through a shell, so `&`, `>` and `%` are safe.
    tauri_plugin_opener::open_url(url, None::<&str>)
        .map_err(|e| format!("Failed to open URL: {}", e))?;
    Ok(())
}

/// Stops Windows from flashing a console window when the GUI app runs a console program.
pub fn hide_console(cmd: &mut Command) -> &mut Command {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

/// Deletes the file when dropped, so every exit path cleans up.
struct TempFile(std::path::PathBuf);

impl TempFile {
    fn new(extension: &str) -> Self {
        TempFile(std::env::temp_dir().join(format!("midi-link-{}.{}", uuid::Uuid::new_v4(), extension)))
    }
}

impl Drop for TempFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

fn execute_script(script_type: &ScriptType, content: &str, timeout: Duration) -> ActionResult {
    info!("Executing script: type={:?}, content length={}", script_type, content.len());

    let batch_file = TempFile::new("cmd");
    let stderr_file = TempFile::new("err");

    let mut cmd = match script_type {
        ScriptType::PowerShell if cfg!(windows) => {
            let mut c = Command::new("powershell");
            c.args(["-NoProfile", "-Command", content]);
            c
        }
        ScriptType::Cmd if cfg!(windows) => {
            // `cmd /c <text>` mangles quotes and runs only the first line, so use a file.
            let body = content.lines().collect::<Vec<_>>().join("\r\n");
            std::fs::write(&batch_file.0, format!("@echo off\r\nchcp 65001 >nul\r\n{}\r\n", body))?;
            let mut c = Command::new("cmd");
            c.arg("/d").arg("/c").arg(&batch_file.0);
            c
        }
        ScriptType::Bash if !cfg!(windows) => {
            let mut c = Command::new("bash");
            c.args(["-c", content]);
            c
        }
        other => return Err(format!("{:?} scripts are not available on this platform", other).into()),
    };

    // Output goes to null / a file: an undrained pipe would block chatty scripts.
    cmd.current_dir(std::env::temp_dir())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(std::fs::File::create(&stderr_file.0)?)
        .env_remove("TAURI_ENV")
        .env_remove("DATABASE_URL")
        .env_remove("SECRET_KEY")
        .env_remove("API_KEY")
        .env_remove("AWS_SECRET_ACCESS_KEY")
        .env_remove("GITHUB_TOKEN");
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0); // lets a timeout kill the script's children too
    }

    let mut child = hide_console(&mut cmd).spawn()
        .map_err(|e| format!("Failed to start script: {}", e))?;
    let start = Instant::now();

    loop {
        if let Some(status) = child.try_wait()? {
            if status.success() {
                return Ok(());
            }
            let stderr = std::fs::read(&stderr_file.0).unwrap_or_default();
            let stderr: String = String::from_utf8_lossy(&stderr).trim().chars().take(500).collect();
            return Err(format!("Script failed ({}): {}", status, stderr).into());
        }
        if start.elapsed() > timeout {
            warn!("Script exceeded {:?}, killing it", timeout);
            kill_tree(&mut child);
            return Err(format!("Script timed out after {}s", timeout.as_secs()).into());
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

fn kill_tree(child: &mut std::process::Child) {
    let pid = child.id();
    #[cfg(windows)]
    let _ = hide_console(Command::new("taskkill").args(["/T", "/F", "/PID", &pid.to_string()])).output();
    #[cfg(unix)]
    let _ = Command::new("kill").args(["-KILL", "--", &format!("-{}", pid)]).output();
    let _ = child.kill();
    let _ = child.wait();
}

fn string_to_modifier(modifier: &str) -> Option<Key> {
    match modifier.to_lowercase().as_str() {
        "ctrl" | "control" => Some(Key::Control),
        "alt" => Some(Key::Alt),
        "shift" => Some(Key::Shift),
        "meta" | "super" | "cmd" => Some(Key::Meta),
        _ => None,
    }
}

/// Keep the named keys in sync with `NAMED_KEYS` in `src/utils/keys.ts`.
fn string_to_key(key_str: &str) -> Option<Key> {
    let key = key_str.to_lowercase();
    let mut chars = key.chars();
    if let (Some(c), None) = (chars.next(), chars.next()) {
        return (!c.is_whitespace() && !c.is_control()).then_some(Key::Unicode(c));
    }
    match key.as_str() {
        "space" => Some(Key::Space),
        "enter" | "return" => Some(Key::Return),
        "tab" => Some(Key::Tab),
        "escape" | "esc" => Some(Key::Escape),
        "backspace" => Some(Key::Backspace),
        "delete" => Some(Key::Delete),
        "up" => Some(Key::UpArrow),
        "down" => Some(Key::DownArrow),
        "left" => Some(Key::LeftArrow),
        "right" => Some(Key::RightArrow),
        "home" => Some(Key::Home),
        "end" => Some(Key::End),
        "pageup" => Some(Key::PageUp),
        "pagedown" => Some(Key::PageDown),
        "capslock" => Some(Key::CapsLock),
        #[cfg(not(target_os = "macos"))]
        "insert" => Some(Key::Insert),
        #[cfg(not(target_os = "macos"))]
        "numlock" => Some(Key::Numlock),
        #[cfg(not(target_os = "macos"))]
        "pause" => Some(Key::Pause),
        #[cfg(not(target_os = "macos"))]
        "printscreen" => Some(Key::PrintScr),
        #[cfg(target_os = "windows")]
        "scrolllock" => Some(Key::Scroll),
        #[cfg(target_os = "linux")]
        "scrolllock" => Some(Key::ScrollLock),
        "f1" => Some(Key::F1),
        "f2" => Some(Key::F2),
        "f3" => Some(Key::F3),
        "f4" => Some(Key::F4),
        "f5" => Some(Key::F5),
        "f6" => Some(Key::F6),
        "f7" => Some(Key::F7),
        "f8" => Some(Key::F8),
        "f9" => Some(Key::F9),
        "f10" => Some(Key::F10),
        "f11" => Some(Key::F11),
        "f12" => Some(Key::F12),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // -- string_to_key tests --

    #[test]
    fn key_lowercase_letters() {
        for c in 'a'..='z' {
            let result = string_to_key(&c.to_string());
            assert_eq!(result, Some(Key::Unicode(c)), "Failed for key '{}'", c);
        }
    }

    #[test]
    fn key_uppercase_maps_to_lowercase() {
        assert_eq!(string_to_key("A"), Some(Key::Unicode('a')));
        assert_eq!(string_to_key("Z"), Some(Key::Unicode('z')));
    }

    #[test]
    fn key_digits() {
        for d in '0'..='9' {
            let result = string_to_key(&d.to_string());
            assert_eq!(result, Some(Key::Unicode(d)), "Failed for key '{}'", d);
        }
    }

    #[test]
    fn key_special_names() {
        assert_eq!(string_to_key("space"), Some(Key::Space));
        assert_eq!(string_to_key("enter"), Some(Key::Return));
        assert_eq!(string_to_key("return"), Some(Key::Return));
        assert_eq!(string_to_key("tab"), Some(Key::Tab));
        assert_eq!(string_to_key("escape"), Some(Key::Escape));
        assert_eq!(string_to_key("esc"), Some(Key::Escape));
        assert_eq!(string_to_key("backspace"), Some(Key::Backspace));
        assert_eq!(string_to_key("delete"), Some(Key::Delete));
    }

    #[test]
    fn key_function_keys() {
        assert_eq!(string_to_key("f1"), Some(Key::F1));
        assert_eq!(string_to_key("f5"), Some(Key::F5));
        assert_eq!(string_to_key("f12"), Some(Key::F12));
    }

    #[test]
    fn key_unknown_returns_none() {
        assert_eq!(string_to_key("unknown"), None);
        assert_eq!(string_to_key(""), None);
        assert_eq!(string_to_key("ctrl"), None);  // modifiers are not keys
        assert_eq!(string_to_key("f13"), None);
    }

    // -- Action serialization tests --

    #[test]
    fn action_keyboard_shortcut_serializes() {
        let action = Action::KeyboardShortcut {
            keys: vec!["a".to_string()],
            modifiers: vec!["ctrl".to_string()],
        };
        let json = serde_json::to_string(&action).unwrap();
        assert!(json.contains("KeyboardShortcut"));
        assert!(json.contains("ctrl"));
    }

    #[test]
    fn action_launch_application_serializes() {
        let action = Action::LaunchApplication {
            path: "C:\\app.exe".to_string(),
            args: vec!["--flag".to_string()],
        };
        let json = serde_json::to_string(&action).unwrap();
        let deserialized: Action = serde_json::from_str(&json).unwrap();
        if let Action::LaunchApplication { path, args } = deserialized {
            assert_eq!(path, "C:\\app.exe");
            assert_eq!(args, vec!["--flag"]);
        } else {
            panic!("Wrong action type after deserialization");
        }
    }

    #[test]
    fn action_open_url_roundtrip() {
        let action = Action::OpenUrl { url: "https://example.com".to_string() };
        let json = serde_json::to_string(&action).unwrap();
        let deserialized: Action = serde_json::from_str(&json).unwrap();
        if let Action::OpenUrl { url } = deserialized {
            assert_eq!(url, "https://example.com");
        } else {
            panic!("Wrong action type");
        }
    }

    #[test]
    fn action_type_text_roundtrip() {
        let action = Action::TypeText { text: "Hello World".to_string() };
        let json = serde_json::to_string(&action).unwrap();
        let deserialized: Action = serde_json::from_str(&json).unwrap();
        if let Action::TypeText { text } = deserialized {
            assert_eq!(text, "Hello World");
        } else {
            panic!("Wrong action type");
        }
    }

    #[test]
    fn action_mouse_click_roundtrip() {
        let action = Action::MouseClick { button: "left".to_string(), x: 100, y: 200 };
        let json = serde_json::to_string(&action).unwrap();
        let deserialized: Action = serde_json::from_str(&json).unwrap();
        if let Action::MouseClick { button, x, y } = deserialized {
            assert_eq!(button, "left");
            assert_eq!(x, 100);
            assert_eq!(y, 200);
        } else {
            panic!("Wrong action type");
        }
    }

    #[test]
    fn action_system_command_all_variants_serialize() {
        let commands = vec![
            SystemCommandType::VolumeUp,
            SystemCommandType::VolumeDown,
            SystemCommandType::Mute,
            SystemCommandType::PlayPause,
            SystemCommandType::NextTrack,
            SystemCommandType::PreviousTrack,
            SystemCommandType::BrightnessUp,
            SystemCommandType::BrightnessDown,
            SystemCommandType::Sleep,
            SystemCommandType::Lock,
            SystemCommandType::MinimizeWindow,
            SystemCommandType::MaximizeWindow,
            SystemCommandType::CloseWindow,
            SystemCommandType::SwitchDesktop,
            SystemCommandType::TaskView,
            SystemCommandType::Screenshot,
            SystemCommandType::ClipboardCopy,
            SystemCommandType::ClipboardPaste,
        ];
        for cmd in commands {
            let action = Action::SystemCommand { command_type: cmd.clone() };
            let json = serde_json::to_string(&action).unwrap();
            let deserialized: Action = serde_json::from_str(&json).unwrap();
            if let Action::SystemCommand { command_type } = deserialized {
                assert_eq!(command_type, cmd);
            } else {
                panic!("Wrong action type for {:?}", cmd);
            }
        }
    }

    #[test]
    fn removed_system_commands_deserialize_as_unsupported() {
        for legacy in ["Shutdown", "Restart", "FutureCommand"] {
            let json = format!(r#"{{"SystemCommand":{{"command_type":"{}"}}}}"#, legacy);
            let action: Action = serde_json::from_str(&json).unwrap();
            assert!(matches!(action, Action::SystemCommand { command_type: SystemCommandType::Unsupported }));
            let err = ActionEngine::default().execute_action(&action).unwrap_err();
            assert!(err.to_string().contains("no longer supported"));
        }
    }

    #[test]
    fn action_multi_step_macro_roundtrip() {
        let action = Action::MultiStepMacro {
            steps: vec![
                MacroStep {
                    action: Box::new(Action::TypeText { text: "step1".to_string() }),
                    delay_ms: 100,
                },
                MacroStep {
                    action: Box::new(Action::OpenUrl { url: "https://test.com".to_string() }),
                    delay_ms: 0,
                },
            ],
        };
        let json = serde_json::to_string(&action).unwrap();
        let deserialized: Action = serde_json::from_str(&json).unwrap();
        if let Action::MultiStepMacro { steps } = deserialized {
            assert_eq!(steps.len(), 2);
            assert_eq!(steps[0].delay_ms, 100);
            assert_eq!(steps[1].delay_ms, 0);
        } else {
            panic!("Wrong action type");
        }
    }

    #[test]
    fn action_script_execution_roundtrip() {
        let action = Action::ScriptExecution {
            script_type: ScriptType::PowerShell,
            content: "Write-Host 'Hello'".to_string(),
        };
        let json = serde_json::to_string(&action).unwrap();
        let deserialized: Action = serde_json::from_str(&json).unwrap();
        if let Action::ScriptExecution { script_type, content } = deserialized {
            assert!(matches!(script_type, ScriptType::PowerShell));
            assert_eq!(content, "Write-Host 'Hello'");
        } else {
            panic!("Wrong action type");
        }
    }

    #[test]
    fn script_type_all_variants() {
        let types = vec![ScriptType::PowerShell, ScriptType::Bash, ScriptType::Cmd];
        for st in types {
            let json = serde_json::to_string(&st).unwrap();
            let deserialized: ScriptType = serde_json::from_str(&json).unwrap();
            assert_eq!(
                serde_json::to_string(&deserialized).unwrap(),
                json
            );
        }
    }

    #[test]
    fn action_mapping_serializes() {
        let mapping = ActionMapping {
            id: "m-1".to_string(),
            name: "Test".to_string(),
            midi_channel: 0,
            midi_note_or_cc: 60,
            trigger_type: TriggerType::ControlChange,
            action: Action::TypeText { text: "hello".to_string() },
        };
        let json = serde_json::to_string(&mapping).unwrap();
        let deserialized: ActionMapping = serde_json::from_str(&json).unwrap();
        assert_eq!(deserialized.id, "m-1");
        assert_eq!(deserialized.name, "Test");
        assert_eq!(deserialized.midi_channel, 0);
        assert_eq!(deserialized.midi_note_or_cc, 60);
        assert_eq!(deserialized.trigger_type, TriggerType::ControlChange);
    }

    #[test]
    fn mapping_without_trigger_type_loads_as_note() {
        let json = r#"{"id":"m","name":"Old","midi_channel":0,"midi_note_or_cc":60,"action":{"TypeText":{"text":"x"}}}"#;
        let mapping: ActionMapping = serde_json::from_str(json).unwrap();
        assert_eq!(mapping.trigger_type, TriggerType::Note);
    }

    #[test]
    fn key_navigation_and_punctuation() {
        assert_eq!(string_to_key("up"), Some(Key::UpArrow));
        assert_eq!(string_to_key("pagedown"), Some(Key::PageDown));
        assert_eq!(string_to_key(","), Some(Key::Unicode(',')));
        assert_eq!(string_to_key(" "), None);
        assert_eq!(string_to_key("foo"), None);
    }

    #[test]
    fn unsupported_key_is_an_error_not_a_silent_success() {
        let action = Action::KeyboardShortcut { keys: vec!["foo".to_string()], modifiers: vec![] };
        let error = ActionEngine::default().execute_action(&action).unwrap_err();
        assert!(error.to_string().contains("Unsupported key: foo"));
    }

    #[test]
    fn macro_sleeps_before_step_not_after() {
        let noop = Action::MultiStepMacro { steps: vec![] };
        let fail_fast = Action::KeyboardShortcut { keys: vec!["__invalid__".to_string()], modifiers: vec![] };
        let macro_action = Action::MultiStepMacro {
            steps: vec![
                MacroStep { action: Box::new(noop), delay_ms: 0 },
                MacroStep { action: Box::new(fail_fast), delay_ms: 250 },
            ],
        };
        let start = Instant::now();
        let error = ActionEngine::default().execute_action(&macro_action).unwrap_err();
        assert!(error.to_string().contains("Unsupported key"));
        assert!(start.elapsed() >= Duration::from_millis(220));
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn windows_brightness_is_unsupported() {
        for command_type in [SystemCommandType::BrightnessUp, SystemCommandType::BrightnessDown] {
            let error = ActionEngine::default()
                .execute_action(&Action::SystemCommand { command_type })
                .unwrap_err();
            assert!(error.to_string().contains("not supported on Windows"));
        }
    }

    #[test]
    fn detects_macos_app_bundle_directories() {
        let dir = std::env::temp_dir().join(format!("midi-link-test-{}.app", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        assert!(is_macos_app_bundle(&dir));
        let _ = std::fs::remove_dir_all(&dir);
        assert!(!is_macos_app_bundle(&dir));
    }

    #[test]
    fn url_validation() {
        assert!(validate_url("https://example.com/?a=1&b=2").is_ok());
        assert!(validate_url("mailto:someone@example.com").is_ok());
        assert!(validate_url("file:///etc/passwd").is_err());
        assert!(validate_url("https://example.com/\nfoo").is_err());
    }

    // -- Script execution (runs real, harmless scripts) --

    #[cfg(windows)]
    const SHELL: ScriptType = ScriptType::Cmd;
    #[cfg(not(windows))]
    const SHELL: ScriptType = ScriptType::Bash;

    #[test]
    fn script_runs_every_line_and_keeps_quotes() {
        let out = TempFile::new("out file"); // the space makes quoting matter
        let script = format!("echo one> \"{0}\"\necho two>> \"{0}\"", out.0.display());
        execute_script(&SHELL, &script, SCRIPT_TIMEOUT).unwrap();
        let written = std::fs::read_to_string(&out.0).unwrap();
        assert_eq!(written.lines().map(str::trim).collect::<Vec<_>>(), ["one", "two"]);
    }

    #[test]
    fn script_failure_reports_stderr() {
        let error = execute_script(&SHELL, "echo broken 1>&2\nexit 3", SCRIPT_TIMEOUT).unwrap_err().to_string();
        assert!(error.contains("broken"), "{}", error);
    }

    #[test]
    fn script_with_large_output_does_not_hang() {
        #[cfg(windows)]
        let script = "for /L %%i in (1,1,5000) do @echo 0123456789012345678901234567890123456789 1>&2";
        #[cfg(not(windows))]
        let script = "for i in $(seq 5000); do echo 0123456789012345678901234567890123456789 >&2; done";
        execute_script(&SHELL, script, SCRIPT_TIMEOUT).unwrap();
    }

    #[test]
    fn script_timeout_kills_the_script() {
        #[cfg(windows)]
        let script = "ping -n 20 127.0.0.1";
        #[cfg(not(windows))]
        let script = "sleep 20";
        let start = Instant::now();
        let error = execute_script(&SHELL, script, Duration::from_millis(300)).unwrap_err();
        assert!(error.to_string().contains("timed out"));
        assert!(start.elapsed() < Duration::from_secs(10));
    }
}
