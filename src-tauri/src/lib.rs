mod midi;
mod actions;
mod profiles;
mod app_detector;

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::thread::JoinHandle;
use tauri::{Manager, State, Emitter};
use midi::{MidiEvent, MidiHandler, MidiMessageType, TriggerDetector};
use actions::{ActionEngine, ActionMapping, Action};
use profiles::{ProfileManager, Profile, SmartSwitchRule};
use app_detector::ActiveApp;
use log::{error, info};

type MidiHandlerState = Arc<Mutex<Option<MidiHandler>>>;
type MidiLearnState = Arc<AtomicBool>;
type ActionEngineState = Arc<ActionEngine>;
type ProfileManagerState = Arc<Mutex<Option<ProfileManager>>>;

/// Finds what the active profile maps to this MIDI event, if anything.
/// Returns `None` while MIDI Learn mode is active so pressing a control only
/// populates the UI without executing its mapped action.
fn mapping_for_event(
    detector: &mut TriggerDetector,
    profile_manager: &Mutex<Option<ProfileManager>>,
    learn_mode: &AtomicBool,
    event: &MidiEvent,
) -> Option<ActionMapping> {
    let key = detector.detect(event)?;
    if learn_mode.load(Ordering::Relaxed) {
        return None;
    }
    let guard = profile_manager.lock().ok()?;
    guard.as_ref()?.get_active_profile()?.get_mapping(&key).cloned()
}

/// Runs an action triggered by MIDI and reports failures to the frontend.
fn run_action(app_handle: &tauri::AppHandle, action: &Action) {
    if let Err(e) = app_handle.state::<ActionEngineState>().execute_action(action) {
        error!("Action failed: {}", e);
        let _ = app_handle.emit("action-error", e.to_string());
    }
}

/// Runs actions off the MIDI thread, so no action can delay incoming MIDI events.
struct Dispatcher {
    run: Arc<dyn Fn(&Action) + Send + Sync>,
    /// One worker runs quick actions, in the order they were triggered.
    quick: mpsc::Sender<Action>,
    /// Macros and scripts get a thread each, keyed by mapping id.
    slow: HashMap<String, JoinHandle<()>>,
}

impl Dispatcher {
    fn new(run: impl Fn(&Action) + Send + Sync + 'static) -> Self {
        let run: Arc<dyn Fn(&Action) + Send + Sync> = Arc::new(run);
        let (quick, actions) = mpsc::channel::<Action>();
        let worker_run = run.clone();
        // Ends when the dispatcher, which owns the sender, is dropped
        std::thread::spawn(move || actions.iter().for_each(|action| worker_run(&action)));
        Dispatcher { run, quick, slow: HashMap::new() }
    }

    /// A macro or script that is still running is not started again, so mashing a pad
    /// cannot pile up processes.
    fn dispatch(&mut self, mapping: ActionMapping) {
        let ActionMapping { id, action, .. } = mapping;
        if !action.is_slow() {
            let _ = self.quick.send(action);
            return;
        }
        if self.slow.get(&id).is_some_and(|thread| !thread.is_finished()) {
            info!("Ignoring trigger: mapping {} is still running", id);
            return;
        }
        let run = self.run.clone();
        self.slow.insert(id, std::thread::spawn(move || run(&action)));
    }
}

/// Spawns a thread that sends MIDI events to the frontend and runs the mapped actions.
/// It ends when the MidiHandler, which owns the sending side, is dropped.
fn spawn_midi_event_loop(
    app_handle: tauri::AppHandle,
    event_receiver: Arc<Mutex<Option<mpsc::Receiver<MidiEvent>>>>,
) {
    std::thread::spawn(move || {
        let Some(receiver) = event_receiver.lock().ok().and_then(|mut guard| guard.take()) else {
            return;
        };
        let mut detector = TriggerDetector::default();
        let action_handle = app_handle.clone();
        let mut dispatcher = Dispatcher::new(move |action| run_action(&action_handle, action));
        while let Ok(event) = receiver.recv() {
            // MIDI clock and active sensing arrive constantly and would flood the monitor
            if matches!(event.message_type, MidiMessageType::Unknown) {
                continue;
            }
            if let Err(e) = app_handle.emit("midi-event", &event) {
                error!("Failed to emit MIDI event: {}", e);
            }
            let profile_manager = app_handle.state::<ProfileManagerState>();
            let learn_mode = app_handle.state::<MidiLearnState>();
            if let Some(mapping) = mapping_for_event(&mut detector, &profile_manager, &learn_mode, &event) {
                dispatcher.dispatch(mapping);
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

/// Suppresses mapped action execution while the UI is listening for a MIDI Learn control.
#[tauri::command]
async fn set_midi_learn_mode(
    learn_mode: State<'_, MidiLearnState>,
    enabled: bool,
) -> Result<(), String> {
    learn_mode.store(enabled, Ordering::Relaxed);
    Ok(())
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
        manager.save_mapping(mapping).map_err(|e| e.to_string())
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
        .manage(MidiLearnState::new(AtomicBool::new(false)))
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
            set_midi_learn_mode,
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
        let learn_mode = AtomicBool::new(false);
        let mut detector = TriggerDetector::default();
        let mut action_for = |bytes: &[u8]| {
            mapping_for_event(
                &mut detector,
                &manager,
                &learn_mode,
                &parse_midi_message("dev", 0, bytes).unwrap(),
            )
            .map(|mapping| mapping.action)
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
    fn learn_mode_suppresses_mapped_actions() {
        let dir = std::env::temp_dir().join(format!("midi-link-test-{}", uuid::Uuid::new_v4()));
        let mut manager = ProfileManager::from_dir(dir.clone()).unwrap();
        manager
            .get_active_profile_mut()
            .unwrap()
            .add_mapping(mapping(TriggerType::Note, Action::TypeText { text: "hi".to_string() }));
        let manager = Mutex::new(Some(manager));
        let learn_mode = AtomicBool::new(true);
        let mut detector = TriggerDetector::default();
        let event = parse_midi_message("dev", 0, &[0x90, 60, 100]).unwrap();

        assert!(mapping_for_event(&mut detector, &manager, &learn_mode, &event).is_none());
        learn_mode.store(false, Ordering::Relaxed);
        assert!(mapping_for_event(&mut detector, &manager, &learn_mode, &event).is_some());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn running_macro_is_not_restarted_and_does_not_block_quick_actions() {
        let (started, starts) = mpsc::channel();
        let (release, gate) = mpsc::channel::<()>();
        let (started, gate) = (Mutex::new(started), Mutex::new(gate));
        let mut dispatcher = Dispatcher::new(move |action| {
            started.lock().unwrap().send(action.is_slow()).unwrap();
            if action.is_slow() {
                gate.lock().unwrap().recv().unwrap();
            }
        });
        let slow = || mapping(TriggerType::Note, Action::MultiStepMacro { steps: vec![] });
        let quick = || mapping(TriggerType::ControlChange, Action::TypeText { text: String::new() });
        let next = || starts.recv_timeout(std::time::Duration::from_secs(5)).unwrap();

        dispatcher.dispatch(slow());
        assert!(next());
        dispatcher.dispatch(slow()); // ignored: still running
        dispatcher.dispatch(quick()); // runs even though the macro is blocked
        assert!(!next());

        release.send(()).unwrap();
        while !dispatcher.slow["Note"].is_finished() {
            std::thread::yield_now();
        }
        dispatcher.dispatch(slow()); // finished, so it may run again
        assert!(next());
        release.send(()).unwrap();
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
