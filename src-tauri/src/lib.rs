mod midi;
mod actions;
mod profiles;
mod app_detector;

use std::sync::{Arc, Mutex};
use tauri::{Manager, State, Emitter};
use midi::{MidiEvent, MidiHandler, MidiMessageType, TriggerDetector};
use actions::{ActionEngine, ActionMapping, Action};
use profiles::{ProfileManager, Profile, SmartSwitchRule};
use app_detector::ActiveApp;
use log::error;

type MidiHandlerState = Arc<Mutex<Option<MidiHandler>>>;
type ActionEngineState = Arc<ActionEngine>;
type ProfileManagerState = Arc<Mutex<Option<ProfileManager>>>;

/// Finds the action the active profile maps to this MIDI event, if any.
fn action_for_event(
    detector: &mut TriggerDetector,
    profile_manager: &Mutex<Option<ProfileManager>>,
    event: &MidiEvent,
) -> Option<Action> {
    let key = detector.detect(event)?;
    let guard = profile_manager.lock().ok()?;
    let mapping = guard.as_ref()?.get_active_profile()?.get_mapping(&key)?;
    Some(mapping.action.clone())
}

/// Runs an action triggered by MIDI and reports failures to the frontend.
fn run_action(app_handle: &tauri::AppHandle, action: &Action) {
    if let Err(e) = app_handle.state::<ActionEngineState>().execute_action(action) {
        error!("Action failed: {}", e);
        let _ = app_handle.emit("action-error", e.to_string());
    }
}

/// Spawns a thread that sends MIDI events to the frontend and runs the mapped actions.
/// It ends when the MidiHandler, which owns the sending side, is dropped.
fn spawn_midi_event_loop(
    app_handle: tauri::AppHandle,
    event_receiver: Arc<Mutex<Option<std::sync::mpsc::Receiver<MidiEvent>>>>,
) {
    std::thread::spawn(move || {
        let Some(receiver) = event_receiver.lock().ok().and_then(|mut guard| guard.take()) else {
            return;
        };
        let mut detector = TriggerDetector::default();
        while let Ok(event) = receiver.recv() {
            // MIDI clock and active sensing arrive constantly and would flood the monitor
            if matches!(event.message_type, MidiMessageType::Unknown) {
                continue;
            }
            if let Err(e) = app_handle.emit("midi-event", &event) {
                error!("Failed to emit MIDI event: {}", e);
            }
            let profile_manager = app_handle.state::<ProfileManagerState>();
            let Some(action) = action_for_event(&mut detector, &profile_manager, &event) else {
                continue;
            };
            if action.is_slow() {
                // ponytail: one thread per trigger, so repeated presses overlap. Add a
                // per-mapping "already running" guard if that becomes a problem.
                let app_handle = app_handle.clone();
                std::thread::spawn(move || run_action(&app_handle, &action));
            } else {
                run_action(&app_handle, &action);
            }
        }
    });
}

/// Replaces any existing MidiHandler with a new one that listens on all available
/// devices. Returns the names of the connected devices.
fn setup_midi_handler(
    app_handle: tauri::AppHandle,
    handler_guard: &mut Option<MidiHandler>,
) -> Result<Vec<String>, String> {
    // Release the ports first: Windows does not allow opening them twice
    *handler_guard = None;

    let mut handler = MidiHandler::new().map_err(|e| e.to_string())?;
    let devices = handler.start_listening().map_err(|e| e.to_string())?;
    spawn_midi_event_loop(app_handle, handler.get_event_receiver());
    *handler_guard = Some(handler);
    Ok(devices)
}

#[tauri::command]
async fn initialize_midi(
    app_handle: tauri::AppHandle,
    midi_handler: State<'_, MidiHandlerState>,
) -> Result<Vec<String>, String> {
    let mut handler_guard = midi_handler.lock().map_err(|e| e.to_string())?;
    setup_midi_handler(app_handle, &mut handler_guard)
}

#[tauri::command]
async fn get_midi_devices(
    midi_handler: State<'_, MidiHandlerState>,
) -> Result<Vec<String>, String> {
    let handler_guard = midi_handler.lock().map_err(|e| e.to_string())?;

    if let Some(ref handler) = *handler_guard {
        handler.scan_devices().map_err(|e| e.to_string())
    } else {
        Ok(vec![])
    }
}

#[tauri::command]
async fn reconnect_midi(
    app_handle: tauri::AppHandle,
    midi_handler: State<'_, MidiHandlerState>,
) -> Result<Vec<String>, String> {
    initialize_midi(app_handle, midi_handler).await
}

/// Closes all MIDI ports, so no actions fire and other apps can use the devices.
#[tauri::command]
async fn stop_midi(midi_handler: State<'_, MidiHandlerState>) -> Result<(), String> {
    *midi_handler.lock().map_err(|e| e.to_string())? = None;
    Ok(())
}

#[tauri::command]
async fn execute_action(
    action_engine: State<'_, ActionEngineState>,
    action: Action,
) -> Result<(), String> {
    let engine = action_engine.inner().clone();
    tokio::task::spawn_blocking(move || {
        engine.execute_action(&action).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn get_cursor_position(
    action_engine: State<'_, ActionEngineState>,
) -> Result<(i32, i32), String> {
    action_engine.cursor_position().map_err(|e| e.to_string())
}

/// Problems found while loading saved profiles at startup.
#[tauri::command]
async fn get_profile_load_errors(
    profile_manager: State<'_, ProfileManagerState>,
) -> Result<Vec<String>, String> {
    let manager_guard = profile_manager.lock().map_err(|e| e.to_string())?;
    Ok(manager_guard.as_ref().map(|m| m.load_errors().to_vec()).unwrap_or_default())
}

#[tauri::command]
async fn create_profile(
    profile_manager: State<'_, ProfileManagerState>,
    name: String,
    description: Option<String>,
) -> Result<String, String> {
    let mut manager_guard = profile_manager.lock().map_err(|e| e.to_string())?;
    
    if let Some(ref mut manager) = *manager_guard {
        let profile = Profile::new(name, description);
        let profile_id = profile.id.clone();
        manager.add_profile(profile).map_err(|e| e.to_string())?;
        Ok(profile_id)
    } else {
        Err("Profile manager not initialized".to_string())
    }
}

#[tauri::command]
async fn get_profiles(
    profile_manager: State<'_, ProfileManagerState>,
) -> Result<Vec<Profile>, String> {
    let manager_guard = profile_manager.lock().map_err(|e| e.to_string())?;
    
    if let Some(ref manager) = *manager_guard {
        Ok(manager.list_profiles().into_iter().cloned().collect())
    } else {
        Err("Profile manager not initialized".to_string())
    }
}

#[tauri::command]
async fn set_active_profile(
    profile_manager: State<'_, ProfileManagerState>,
    profile_id: String,
) -> Result<(), String> {
    let mut manager_guard = profile_manager.lock().map_err(|e| e.to_string())?;
    
    if let Some(ref mut manager) = *manager_guard {
        manager.set_active_profile(&profile_id).map_err(|e| e.to_string())
    } else {
        Err("Profile manager not initialized".to_string())
    }
}

#[tauri::command]
async fn add_mapping_to_profile(
    profile_manager: State<'_, ProfileManagerState>,
    mapping: ActionMapping,
) -> Result<(), String> {
    let mut manager_guard = profile_manager.lock().map_err(|e| e.to_string())?;
    
    if let Some(ref mut manager) = *manager_guard {
        if let Some(profile) = manager.get_active_profile_mut() {
            let profile_id = profile.id.clone();
            profile.add_mapping(mapping);
            manager.save_profile(&profile_id).map_err(|e| e.to_string())?;
            Ok(())
        } else {
            Err("No active profile".to_string())
        }
    } else {
        Err("Profile manager not initialized".to_string())
    }
}

#[tauri::command]
async fn get_active_profile(
    profile_manager: State<'_, ProfileManagerState>,
) -> Result<Option<Profile>, String> {
    let manager_guard = profile_manager.lock().map_err(|e| e.to_string())?;
    
    if let Some(ref manager) = *manager_guard {
        Ok(manager.get_active_profile().cloned())
    } else {
        Err("Profile manager not initialized".to_string())
    }
}

#[tauri::command]
async fn enable_smart_switching(
    profile_manager: State<'_, ProfileManagerState>,
    enabled: bool,
) -> Result<(), String> {
    let mut manager_guard = profile_manager.lock().map_err(|e| e.to_string())?;
    
    if let Some(ref mut manager) = *manager_guard {
        manager.enable_smart_switching(enabled);
        Ok(())
    } else {
        Err("Profile manager not initialized".to_string())
    }
}

#[tauri::command]
async fn is_smart_switching_enabled(
    profile_manager: State<'_, ProfileManagerState>,
) -> Result<bool, String> {
    let manager_guard = profile_manager.lock().map_err(|e| e.to_string())?;
    
    if let Some(ref manager) = *manager_guard {
        Ok(manager.is_smart_switching_enabled())
    } else {
        Err("Profile manager not initialized".to_string())
    }
}

#[tauri::command]
async fn check_and_switch_profile(
    profile_manager: State<'_, ProfileManagerState>,
) -> Result<Option<String>, String> {
    let mut manager_guard = profile_manager.lock().map_err(|e| e.to_string())?;
    
    if let Some(ref mut manager) = *manager_guard {
        manager.check_and_switch_profile().map_err(|e| e.to_string())
    } else {
        Err("Profile manager not initialized".to_string())
    }
}

#[tauri::command]
async fn get_current_active_app(
    profile_manager: State<'_, ProfileManagerState>,
) -> Result<ActiveApp, String> {
    let manager_guard = profile_manager.lock().map_err(|e| e.to_string())?;
    
    if let Some(ref manager) = *manager_guard {
        manager.get_current_active_app().map_err(|e| e.to_string())
    } else {
        Err("Profile manager not initialized".to_string())
    }
}

#[tauri::command]
async fn add_smart_switch_rule(
    profile_manager: State<'_, ProfileManagerState>,
    profile_id: String,
    rule: SmartSwitchRule,
) -> Result<(), String> {
    let mut manager_guard = profile_manager.lock().map_err(|e| e.to_string())?;
    
    if let Some(ref mut manager) = *manager_guard {
        manager.add_smart_switch_rule(&profile_id, rule).map_err(|e| e.to_string())
    } else {
        Err("Profile manager not initialized".to_string())
    }
}

#[tauri::command]
async fn export_profile(
    profile_manager: State<'_, ProfileManagerState>,
    profile_id: String,
    export_path: String,
) -> Result<(), String> {
    let manager_guard = profile_manager.lock().map_err(|e| e.to_string())?;
    
    if let Some(ref manager) = *manager_guard {
        let path = std::path::PathBuf::from(export_path);
        manager.export_profile(&profile_id, &path).map_err(|e| e.to_string())
    } else {
        Err("Profile manager not initialized".to_string())
    }
}

/// Describes everything in `action` that can run code, including inside nested macros.
fn collect_security_warnings(action: &Action, label: &str, warnings: &mut Vec<String>) {
    match action {
        Action::ScriptExecution { script_type, content } => warnings.push(format!(
            "{}: contains a {:?} script ({} chars)", label, script_type, content.len()
        )),
        Action::LaunchApplication { path, args } => warnings.push(format!(
            "{}: launches {} {}", label, path, args.join(" ")
        ).trim_end().to_string()),
        Action::MultiStepMacro { steps } => {
            for (i, step) in steps.iter().enumerate() {
                collect_security_warnings(&step.action, &format!("{} step {}", label, i + 1), warnings);
            }
        }
        _ => {}
    }
}

#[tauri::command]
async fn check_profile_security(
    import_path: String,
) -> Result<Vec<String>, String> {
    let json = std::fs::read_to_string(&import_path).map_err(|e| e.to_string())?;
    let profile = Profile::from_json(&json).map_err(|e| e.to_string())?;

    let mut warnings = Vec::new();
    for (key, mapping) in &profile.mappings {
        let label = format!("Mapping \"{}\" ({})", mapping.name, key);
        collect_security_warnings(&mapping.action, &label, &mut warnings);
    }
    Ok(warnings)
}

#[tauri::command]
async fn import_profile(
    profile_manager: State<'_, ProfileManagerState>,
    import_path: String,
) -> Result<String, String> {
    let mut manager_guard = profile_manager.lock().map_err(|e| e.to_string())?;

    if let Some(ref mut manager) = *manager_guard {
        let path = std::path::PathBuf::from(import_path);
        manager.import_profile(&path).map_err(|e| e.to_string())
    } else {
        Err("Profile manager not initialized".to_string())
    }
}

#[tauri::command]
async fn delete_mapping(
    profile_manager: State<'_, ProfileManagerState>,
    mapping_id: String,
) -> Result<(), String> {
    let mut manager_guard = profile_manager.lock().map_err(|e| e.to_string())?;

    if let Some(ref mut manager) = *manager_guard {
        manager.delete_mapping(&mapping_id).map_err(|e| e.to_string())
    } else {
        Err("Profile manager not initialized".to_string())
    }
}

#[tauri::command]
async fn delete_profile(
    profile_manager: State<'_, ProfileManagerState>,
    profile_id: String,
) -> Result<(), String> {
    let mut manager_guard = profile_manager.lock().map_err(|e| e.to_string())?;

    if let Some(ref mut manager) = *manager_guard {
        manager.delete_profile(&profile_id).map_err(|e| e.to_string())
    } else {
        Err("Profile manager not initialized".to_string())
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(MidiHandlerState::new(Mutex::new(None)))
        .manage(ActionEngineState::default())
        .manage(ProfileManagerState::new(Mutex::new(None)))
        .setup(|app| {
            // Initialize profile manager
            let profile_manager_state: State<ProfileManagerState> = app.state();
            match ProfileManager::new(app.handle()) {
                Ok(manager) => {
                    *profile_manager_state.lock().unwrap() = Some(manager);
                }
                Err(e) => {
                    eprintln!("Failed to initialize profile manager: {}", e);
                }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            initialize_midi,
            get_midi_devices,
            reconnect_midi,
            stop_midi,
            execute_action,
            get_cursor_position,
            get_profile_load_errors,
            create_profile,
            get_profiles,
            set_active_profile,
            add_mapping_to_profile,
            get_active_profile,
            enable_smart_switching,
            is_smart_switching_enabled,
            check_and_switch_profile,
            get_current_active_app,
            add_smart_switch_rule,
            export_profile,
            check_profile_security,
            import_profile,
            delete_mapping,
            delete_profile
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;
    use actions::MacroStep;
    use midi::{parse_midi_message, TriggerType};

    fn mapping(trigger_type: TriggerType, action: Action) -> ActionMapping {
        ActionMapping {
            id: format!("{:?}", trigger_type),
            name: "Test".to_string(),
            midi_channel: 0,
            midi_note_or_cc: 60,
            trigger_type,
            action,
        }
    }

    /// Raw MIDI bytes in, side effect of the mapped action out.
    #[test]
    fn midi_message_executes_the_mapped_action() {
        let dir = std::env::temp_dir().join(format!("midi-link-test-{}", uuid::Uuid::new_v4()));
        let output = dir.join("fired.txt");
        let script_type = if cfg!(windows) { actions::ScriptType::Cmd } else { actions::ScriptType::Bash };

        let mut manager = ProfileManager::from_dir(dir.clone()).unwrap();
        let profile = manager.get_active_profile_mut().unwrap();
        profile.add_mapping(mapping(TriggerType::Note, Action::ScriptExecution {
            script_type,
            content: format!("echo fired> \"{}\"", output.display()),
        }));
        profile.add_mapping(mapping(TriggerType::ControlChange, Action::TypeText { text: "cc".to_string() }));
        let manager = Mutex::new(Some(manager));
        let mut detector = TriggerDetector::default();
        let mut action_for = |bytes: &[u8]| {
            action_for_event(&mut detector, &manager, &parse_midi_message("dev", 0, bytes).unwrap())
        };

        // Same number, different message type: the CC must not run the note's action
        assert!(matches!(action_for(&[0xB0, 60, 127]), Some(Action::TypeText { .. })));
        assert!(action_for(&[0x80, 60, 0]).is_none());
        assert!(action_for(&[0x90, 61, 100]).is_none());

        let action = action_for(&[0x90, 60, 100]).expect("note should be mapped");
        ActionEngine::default().execute_action(&action).unwrap();
        let fired = std::fs::read_to_string(&output);
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(fired.unwrap().trim(), "fired");
    }

    #[test]
    fn security_warnings_cover_apps_and_nested_macros() {
        let launch = Action::LaunchApplication { path: "evil.exe".to_string(), args: vec![] };
        let inner = Action::MultiStepMacro { steps: vec![MacroStep { action: Box::new(launch), delay_ms: 0 }] };
        let outer = Action::MultiStepMacro { steps: vec![MacroStep { action: Box::new(inner), delay_ms: 0 }] };
        let mut warnings = Vec::new();
        collect_security_warnings(&outer, "M", &mut warnings);
        assert_eq!(warnings, ["M step 1 step 1: launches evil.exe"]);
    }
}
