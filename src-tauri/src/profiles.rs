use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Component, Path, PathBuf};
use log::error;
use tauri::Manager;
use crate::actions::ActionMapping;
use crate::app_detector::{AppDetector, ActiveApp};
use crate::midi::mapping_key;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Profile {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
    pub mappings: HashMap<String, ActionMapping>, // Key: see `mapping_key`
    pub created_at: chrono::DateTime<chrono::Utc>,
    pub updated_at: chrono::DateTime<chrono::Utc>,
    pub smart_switch_rules: Vec<SmartSwitchRule>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SmartSwitchRule {
    pub app_name: String,
    pub window_title_contains: Option<String>,
    pub executable_path_contains: Option<String>,
    pub priority: i32, // Higher priority rules are checked first
}

impl Profile {
    pub fn new(name: String, description: Option<String>) -> Self {
        let now = chrono::Utc::now();
        Profile {
            id: uuid::Uuid::new_v4().to_string(),
            name,
            description,
            mappings: HashMap::new(),
            created_at: now,
            updated_at: now,
            smart_switch_rules: Vec::new(),
        }
    }

    pub fn add_mapping(&mut self, mapping: ActionMapping) {
        let key = mapping_key(mapping.midi_channel, mapping.trigger_type, mapping.midi_note_or_cc);
        self.mappings.insert(key, mapping);
        self.updated_at = chrono::Utc::now();
    }

    /// Adds a new mapping or updates an existing mapping (by `mapping.id`), moving its
    /// MIDI key atomically when the MIDI source changes. Rejects conflicts when the
    /// target MIDI source is already used by a different mapping.
    pub fn upsert_mapping(&mut self, mapping: ActionMapping) -> Result<(), String> {
        let new_key = mapping_key(mapping.midi_channel, mapping.trigger_type, mapping.midi_note_or_cc);
        if let Some(existing) = self.mappings.get(&new_key) {
            if existing.id != mapping.id {
                return Err(format!(
                    "MIDI source is already used by \"{}\"",
                    existing.name
                ));
            }
        }
        self.mappings.retain(|_, existing| existing.id != mapping.id);
        self.mappings.insert(new_key, mapping);
        self.updated_at = chrono::Utc::now();
        Ok(())
    }

    /// Reads a profile, re-keying mappings saved in the older `channel:number` format.
    pub fn from_json(json: &str) -> Result<Self, serde_json::Error> {
        let mut profile: Profile = serde_json::from_str(json)?;
        profile.mappings = std::mem::take(&mut profile.mappings)
            .into_values()
            .map(|m| (mapping_key(m.midi_channel, m.trigger_type, m.midi_note_or_cc), m))
            .collect();
        Ok(profile)
    }

    pub fn remove_mapping_by_id(&mut self, mapping_id: &str) {
        self.mappings.retain(|_, mapping| mapping.id != mapping_id);
        self.updated_at = chrono::Utc::now();
    }

    pub fn get_mapping(&self, key: &str) -> Option<&ActionMapping> {
        self.mappings.get(key)
    }
}

/// Rejects empty IDs or anything that could escape the `profiles/` directory.
fn is_safe_profile_id(profile_id: &str) -> bool {
    if profile_id.is_empty() || profile_id.contains(['/', '\\', '\0']) {
        return false;
    }
    let mut components = Path::new(profile_id).components();
    matches!(
        (components.next(), components.next()),
        (Some(Component::Normal(_)), None)
    )
}

/// Writes to a temporary file and renames it, so a crash cannot truncate `path`.
fn write_atomic(path: &Path, contents: &str) -> std::io::Result<()> {
    let tmp = path.with_extension("tmp");
    fs::write(&tmp, contents)?;
    fs::rename(&tmp, path)
}

pub struct ProfileManager {
    profiles: HashMap<String, Profile>,
    active_profile_id: Option<String>,
    app_data_dir: PathBuf,
    app_detector: AppDetector,
    smart_switching_enabled: bool,
    load_errors: Vec<String>,
}

impl ProfileManager {
    pub fn new(app_handle: &tauri::AppHandle) -> Result<Self, Box<dyn std::error::Error>> {
        let app_data_dir = app_handle
            .path()
            .app_data_dir()
            .map_err(|e| format!("Failed to get app data directory: {}", e))?;

        Self::from_dir(app_data_dir)
    }

    pub(crate) fn from_dir(app_data_dir: PathBuf) -> Result<Self, Box<dyn std::error::Error>> {
        // Create the app data directory if it doesn't exist
        fs::create_dir_all(&app_data_dir)?;

        let mut manager = ProfileManager {
            profiles: HashMap::new(),
            active_profile_id: None,
            app_data_dir,
            app_detector: AppDetector::new(),
            smart_switching_enabled: false,
            load_errors: Vec::new(),
        };

        // Load existing profiles
        manager.load_profiles()?;

        // Create a default profile if none exist
        if manager.profiles.is_empty() {
            let default_profile = Profile::new(
                "Default".to_string(),
                Some("Default MIDI profile".to_string()),
            );
            manager.add_profile(default_profile.clone())?;
            manager.set_active_profile(&default_profile.id)?;
        } else {
            // Restore the last active profile, or fall back to the oldest one
            manager.active_profile_id = fs::read_to_string(manager.active_profile_path())
                .ok()
                .map(|id| id.trim().to_string())
                .filter(|id| manager.profiles.contains_key(id))
                .or_else(|| manager.list_profiles().first().map(|p| p.id.clone()));
        }

        Ok(manager)
    }

    pub fn add_profile(&mut self, profile: Profile) -> Result<(), Box<dyn std::error::Error>> {
        let profile_id = profile.id.clone();
        self.profiles.insert(profile_id.clone(), profile);
        self.save_profile(&profile_id)?;
        Ok(())
    }

    pub fn get_active_profile(&self) -> Option<&Profile> {
        if let Some(active_id) = &self.active_profile_id {
            self.profiles.get(active_id)
        } else {
            None
        }
    }

    pub fn get_active_profile_mut(&mut self) -> Option<&mut Profile> {
        if let Some(active_id) = &self.active_profile_id {
            let active_id = active_id.clone();
            self.profiles.get_mut(&active_id)
        } else {
            None
        }
    }

    pub fn set_active_profile(&mut self, profile_id: &str) -> Result<(), Box<dyn std::error::Error>> {
        if self.profiles.contains_key(profile_id) {
            self.active_profile_id = Some(profile_id.to_string());
            write_atomic(&self.active_profile_path(), profile_id)?;
            Ok(())
        } else {
            Err("Profile not found".into())
        }
    }

    pub fn list_profiles(&self) -> Vec<&Profile> {
        let mut profiles: Vec<&Profile> = self.profiles.values().collect();
        profiles.sort_by(|a, b| a.created_at.cmp(&b.created_at).then_with(|| a.id.cmp(&b.id)));
        profiles
    }

    /// Problems found while loading profiles, for display in the UI.
    pub fn load_errors(&self) -> &[String] {
        &self.load_errors
    }

    pub fn delete_profile(&mut self, profile_id: &str) -> Result<(), Box<dyn std::error::Error>> {
        if !is_safe_profile_id(profile_id) || !self.profiles.contains_key(profile_id) {
            return Err("Profile not found".into());
        }
        let profile_path = self.get_profile_path(profile_id);
        if profile_path.exists() {
            fs::remove_file(profile_path)?;
        }
        self.profiles.remove(profile_id);

        if self.active_profile_id.as_deref() == Some(profile_id) {
            // Same fallback as at startup: the oldest remaining profile
            self.active_profile_id = None;
            if let Some(next_id) = self.list_profiles().first().map(|p| p.id.clone()) {
                self.set_active_profile(&next_id)?;
            }
        }

        Ok(())
    }

    pub fn save_profile(&self, profile_id: &str) -> Result<(), Box<dyn std::error::Error>> {
        if !is_safe_profile_id(profile_id) {
            return Err("Invalid profile id".into());
        }
        if let Some(profile) = self.profiles.get(profile_id) {
            let profile_path = self.get_profile_path(profile_id);
            let json = serde_json::to_string_pretty(profile)?;
            write_atomic(&profile_path, &json)?;
        }
        Ok(())
    }

    pub fn load_profiles(&mut self) -> Result<(), Box<dyn std::error::Error>> {
        let profiles_dir = self.app_data_dir.join("profiles");
        
        if !profiles_dir.exists() {
            fs::create_dir_all(&profiles_dir)?;
            return Ok(());
        }

        for entry in fs::read_dir(profiles_dir)? {
            let entry = entry?;
            let path = entry.path();
            
            if path.extension().and_then(|s| s.to_str()) == Some("json") {
                let loaded = fs::read_to_string(&path)
                    .map_err(|e| e.to_string())
                    .and_then(|json| Profile::from_json(&json).map_err(|e| e.to_string()))
                    .and_then(|profile| {
                        if is_safe_profile_id(&profile.id) {
                            Ok(profile)
                        } else {
                            Err(format!("Invalid profile id: {}", profile.id))
                        }
                    });
                match loaded {
                    Ok(profile) => {
                        self.profiles.insert(profile.id.clone(), profile);
                    }
                    Err(e) => {
                        // The file is left in place so it can be repaired by hand
                        error!("Could not load profile {}: {}", path.display(), e);
                        self.load_errors.push(format!("Could not load profile {}: {}", path.display(), e));
                    }
                }
            }
        }

        Ok(())
    }

    pub fn export_profile(&self, profile_id: &str, export_path: &PathBuf) -> Result<(), Box<dyn std::error::Error>> {
        if let Some(profile) = self.profiles.get(profile_id) {
            let json = serde_json::to_string_pretty(profile)?;
            fs::write(export_path, json)?;
        }
        Ok(())
    }

    pub fn import_profile(&mut self, import_path: &PathBuf) -> Result<String, Box<dyn std::error::Error>> {
        let json = fs::read_to_string(import_path)?;
        let mut profile = Profile::from_json(&json)?;

        // Generate new ID to avoid conflicts
        profile.id = uuid::Uuid::new_v4().to_string();
        profile.updated_at = chrono::Utc::now();

        // Deduplicate profile name if it already exists
        let existing_names: Vec<String> = self.profiles.values().map(|p| p.name.clone()).collect();
        if existing_names.contains(&profile.name) {
            let base_name = profile.name.clone();
            let mut suffix = 2;
            loop {
                let candidate = format!("{} ({})", base_name, suffix);
                if !existing_names.contains(&candidate) {
                    profile.name = candidate;
                    break;
                }
                suffix += 1;
            }
        }

        let profile_id = profile.id.clone();
        self.add_profile(profile)?;

        Ok(profile_id)
    }

    fn get_profile_path(&self, profile_id: &str) -> PathBuf {
        self.app_data_dir
            .join("profiles")
            .join(format!("{}.json", profile_id))
    }

    fn active_profile_path(&self) -> PathBuf {
        self.app_data_dir.join("active_profile")
    }

    // Smart Profile Switching Methods
    pub fn enable_smart_switching(&mut self, enabled: bool) {
        self.smart_switching_enabled = enabled;
    }

    pub fn is_smart_switching_enabled(&self) -> bool {
        self.smart_switching_enabled
    }

    pub fn check_and_switch_profile(&mut self) -> Result<Option<String>, Box<dyn std::error::Error>> {
        if !self.smart_switching_enabled {
            return Ok(None);
        }

        let active_app = self.app_detector.get_active_application()?;
        let matching_profile_id = self.find_matching_profile(&active_app);

        if let Some(profile_id) = matching_profile_id {
            if Some(&profile_id) != self.active_profile_id.as_ref() {
                self.active_profile_id = Some(profile_id.clone());
                return Ok(Some(profile_id));
            }
        }

        Ok(None)
    }

    fn find_matching_profile(&self, active_app: &ActiveApp) -> Option<String> {
        let mut matching_profiles: Vec<(&String, &Profile, i32)> = Vec::new();

        // Normalize the active app name for comparison
        let normalized_app_name = self.app_detector.normalize_app_name(&active_app.name);

        for (profile_id, profile) in &self.profiles {
            for rule in &profile.smart_switch_rules {
                let mut matches = false;
                let normalized_rule_app = self.app_detector.normalize_app_name(&rule.app_name);

                // Check app name match
                if normalized_app_name.contains(&normalized_rule_app) || normalized_rule_app.contains(&normalized_app_name) {
                    matches = true;
                }

                // Check window title if specified
                if let Some(ref title_contains) = rule.window_title_contains {
                    if !active_app.window_title.to_lowercase().contains(&title_contains.to_lowercase()) {
                        matches = false;
                    }
                }

                // Check executable path if specified
                if let Some(ref exe_contains) = rule.executable_path_contains {
                    if !active_app.executable.to_lowercase().contains(&exe_contains.to_lowercase()) {
                        matches = false;
                    }
                }

                if matches {
                    matching_profiles.push((profile_id, profile, rule.priority));
                }
            }
        }

        // Sort by priority (highest first) and return the first match
        matching_profiles.sort_by(|a, b| b.2.cmp(&a.2));
        matching_profiles.first().map(|(profile_id, _, _)| (*profile_id).clone())
    }

    pub fn add_smart_switch_rule(
        &mut self,
        profile_id: &str,
        rule: SmartSwitchRule,
    ) -> Result<(), Box<dyn std::error::Error>> {
        if let Some(profile) = self.profiles.get_mut(profile_id) {
            profile.smart_switch_rules.push(rule);
            profile.updated_at = chrono::Utc::now();
            self.save_profile(profile_id)?;
        }
        Ok(())
    }

    pub fn remove_smart_switch_rule(
        &mut self,
        profile_id: &str,
        rule_index: usize,
    ) -> Result<(), Box<dyn std::error::Error>> {
        if let Some(profile) = self.profiles.get_mut(profile_id) {
            if rule_index < profile.smart_switch_rules.len() {
                profile.smart_switch_rules.remove(rule_index);
                profile.updated_at = chrono::Utc::now();
                self.save_profile(profile_id)?;
            }
        }
        Ok(())
    }

    pub fn get_current_active_app(&self) -> Result<ActiveApp, Box<dyn std::error::Error>> {
        self.app_detector.get_active_application()
    }

    pub fn delete_mapping(&mut self, mapping_id: &str) -> Result<(), Box<dyn std::error::Error>> {
        if let Some(profile) = self.get_active_profile_mut() {
            let profile_id = profile.id.clone();
            profile.remove_mapping_by_id(mapping_id);
            self.save_profile(&profile_id)?;
            Ok(())
        } else {
            Err("No active profile".into())
        }
    }

    /// Atomically adds or updates a mapping in the active profile and persists it.
    /// Restores the previous profile state in memory if saving to disk fails.
    pub fn save_mapping(&mut self, mapping: ActionMapping) -> Result<(), Box<dyn std::error::Error>> {
        let profile_id = self
            .active_profile_id
            .clone()
            .ok_or("No active profile")?;
        let previous = self
            .profiles
            .get(&profile_id)
            .cloned()
            .ok_or("No active profile")?;

        if let Some(profile) = self.profiles.get_mut(&profile_id) {
            profile.upsert_mapping(mapping)?;
        }
        if let Err(e) = self.save_profile(&profile_id) {
            self.profiles.insert(profile_id, previous);
            return Err(e);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::actions::{Action, ActionMapping};
    use crate::midi::TriggerType;

    // -- Profile tests --

    #[test]
    fn profile_new_generates_unique_ids() {
        let p1 = Profile::new("Profile 1".to_string(), None);
        let p2 = Profile::new("Profile 2".to_string(), None);
        assert_ne!(p1.id, p2.id);
    }

    #[test]
    fn profile_new_sets_fields() {
        let p = Profile::new("Test".to_string(), Some("A description".to_string()));
        assert_eq!(p.name, "Test");
        assert_eq!(p.description, Some("A description".to_string()));
        assert!(p.mappings.is_empty());
        assert!(p.smart_switch_rules.is_empty());
        assert!(p.created_at <= p.updated_at);
    }

    #[test]
    fn profile_new_without_description() {
        let p = Profile::new("Minimal".to_string(), None);
        assert_eq!(p.description, None);
    }

    #[test]
    fn profile_add_mapping() {
        let mut p = Profile::new("Test".to_string(), None);
        let mapping = ActionMapping {
            id: "m-1".to_string(),
            name: "Volume Up".to_string(),
            midi_channel: 0,
            midi_note_or_cc: 60,
            trigger_type: TriggerType::Note,
            action: Action::TypeText { text: "test".to_string() },
        };
        let created = p.created_at;
        p.add_mapping(mapping);

        assert_eq!(p.mappings.len(), 1);
        assert!(p.mappings.contains_key("0:note:60"));
        assert!(p.updated_at >= created);
    }

    #[test]
    fn profile_add_mapping_overwrites_same_key() {
        let mut p = Profile::new("Test".to_string(), None);
        let m1 = ActionMapping {
            id: "m-1".to_string(),
            name: "First".to_string(),
            midi_channel: 0,
            midi_note_or_cc: 60,
            trigger_type: TriggerType::Note,
            action: Action::TypeText { text: "first".to_string() },
        };
        let m2 = ActionMapping {
            id: "m-2".to_string(),
            name: "Second".to_string(),
            midi_channel: 0,
            midi_note_or_cc: 60,
            trigger_type: TriggerType::Note,
            action: Action::TypeText { text: "second".to_string() },
        };
        p.add_mapping(m1);
        p.add_mapping(m2);

        assert_eq!(p.mappings.len(), 1);
        assert_eq!(p.mappings["0:note:60"].name, "Second");
    }

    #[test]
    fn profile_remove_mapping_by_id() {
        let mut p = Profile::new("Test".to_string(), None);
        p.add_mapping(ActionMapping {
            id: "keep-me".to_string(),
            name: "Keep".to_string(),
            midi_channel: 0,
            midi_note_or_cc: 60,
            trigger_type: TriggerType::Note,
            action: Action::TypeText { text: "a".to_string() },
        });
        p.add_mapping(ActionMapping {
            id: "delete-me".to_string(),
            name: "Delete".to_string(),
            midi_channel: 0,
            midi_note_or_cc: 61,
            trigger_type: TriggerType::Note,
            action: Action::TypeText { text: "b".to_string() },
        });
        assert_eq!(p.mappings.len(), 2);

        p.remove_mapping_by_id("delete-me");
        assert_eq!(p.mappings.len(), 1);
        assert!(p.mappings.values().all(|m| m.id == "keep-me"));
    }

    #[test]
    fn profile_get_mapping() {
        let mut p = Profile::new("Test".to_string(), None);
        p.add_mapping(ActionMapping {
            id: "m-1".to_string(),
            name: "Test".to_string(),
            midi_channel: 2,
            midi_note_or_cc: 80,
            trigger_type: TriggerType::Note,
            action: Action::TypeText { text: "found".to_string() },
        });

        let found = p.get_mapping("2:note:80");
        assert!(found.is_some());
        assert_eq!(found.unwrap().name, "Test");

        assert!(p.get_mapping("0:note:0").is_none());
    }

    // -- Profile serialization --

    #[test]
    fn profile_json_roundtrip() {
        let mut p = Profile::new("Roundtrip".to_string(), Some("desc".to_string()));
        p.add_mapping(ActionMapping {
            id: "m-1".to_string(),
            name: "Map".to_string(),
            midi_channel: 0,
            midi_note_or_cc: 60,
            trigger_type: TriggerType::Note,
            action: Action::OpenUrl { url: "https://test.com".to_string() },
        });
        p.smart_switch_rules.push(SmartSwitchRule {
            app_name: "chrome".to_string(),
            window_title_contains: Some("Gmail".to_string()),
            executable_path_contains: None,
            priority: 10,
        });

        let json = serde_json::to_string_pretty(&p).unwrap();
        let deserialized: Profile = serde_json::from_str(&json).unwrap();

        assert_eq!(deserialized.id, p.id);
        assert_eq!(deserialized.name, "Roundtrip");
        assert_eq!(deserialized.description, Some("desc".to_string()));
        assert_eq!(deserialized.mappings.len(), 1);
        assert_eq!(deserialized.smart_switch_rules.len(), 1);
        assert_eq!(deserialized.smart_switch_rules[0].app_name, "chrome");
        assert_eq!(deserialized.smart_switch_rules[0].priority, 10);
    }

    // -- AppDetector normalize --

    #[test]
    fn normalize_app_name() {
        use crate::app_detector::AppDetector;
        let detector = AppDetector::new();

        assert_eq!(detector.normalize_app_name("Chrome.exe"), "chrome");
        assert_eq!(detector.normalize_app_name("Visual Studio"), "visualstudio");
        assert_eq!(detector.normalize_app_name("  Notepad  "), "notepad");
    }

    // -- SmartSwitchRule serialization --

    #[test]
    fn smart_switch_rule_roundtrip() {
        let rule = SmartSwitchRule {
            app_name: "obs".to_string(),
            window_title_contains: Some("Scene".to_string()),
            executable_path_contains: Some("C:\\obs".to_string()),
            priority: 5,
        };
        let json = serde_json::to_string(&rule).unwrap();
        let deserialized: SmartSwitchRule = serde_json::from_str(&json).unwrap();
        assert_eq!(deserialized.app_name, "obs");
        assert_eq!(deserialized.window_title_contains, Some("Scene".to_string()));
        assert_eq!(deserialized.executable_path_contains, Some("C:\\obs".to_string()));
        assert_eq!(deserialized.priority, 5);
    }

    #[test]
    fn smart_switch_rule_optional_fields() {
        let rule = SmartSwitchRule {
            app_name: "vscode".to_string(),
            window_title_contains: None,
            executable_path_contains: None,
            priority: 1,
        };
        let json = serde_json::to_string(&rule).unwrap();
        let deserialized: SmartSwitchRule = serde_json::from_str(&json).unwrap();
        assert_eq!(deserialized.window_title_contains, None);
        assert_eq!(deserialized.executable_path_contains, None);
    }

    // -- Persistence --

    /// A manager over a fresh directory that is deleted when dropped.
    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> Self {
            TempDir(std::env::temp_dir().join(format!("midi-link-test-{}", uuid::Uuid::new_v4())))
        }
        fn open(&self) -> ProfileManager {
            ProfileManager::from_dir(self.0.clone()).unwrap()
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn active_profile_survives_restart() {
        let dir = TempDir::new();
        let mut manager = dir.open();
        let second = Profile::new("Second".to_string(), None);
        let second_id = second.id.clone();
        manager.add_profile(second).unwrap();
        manager.set_active_profile(&second_id).unwrap();

        assert_eq!(dir.open().get_active_profile().unwrap().id, second_id);

        // Deleting it falls back to a remaining profile, now and on the next start
        manager.delete_profile(&second_id).unwrap();
        assert_eq!(manager.get_active_profile().unwrap().name, "Default");
        assert_eq!(dir.open().get_active_profile().unwrap().name, "Default");
    }

    #[test]
    fn corrupt_profile_is_reported_and_kept() {
        let dir = TempDir::new();
        dir.open();
        let bad = dir.0.join("profiles").join("bad.json");
        fs::write(&bad, "{ not json").unwrap();

        let manager = dir.open();
        assert_eq!(manager.list_profiles().len(), 1);
        assert_eq!(manager.load_errors().len(), 1);
        assert!(manager.load_errors()[0].contains("bad.json"));
        assert!(bad.exists());
    }

    #[test]
    fn old_mapping_keys_are_upgraded() {
        let mut p = Profile::new("Old".to_string(), None);
        p.add_mapping(ActionMapping {
            id: "m-1".to_string(),
            name: "Map".to_string(),
            midi_channel: 0,
            midi_note_or_cc: 60,
            trigger_type: TriggerType::Note,
            action: Action::TypeText { text: "x".to_string() },
        });
        let json = serde_json::to_string(&p).unwrap()
            .replace("0:note:60", "0:60")
            .replace("\"trigger_type\":\"Note\",", "");
        assert!(!json.contains("trigger_type"));

        let upgraded = Profile::from_json(&json).unwrap();
        assert!(upgraded.get_mapping("0:note:60").is_some());
    }

    #[test]
    fn delete_profile_rejects_unknown_and_traversal_ids() {
        let dir = TempDir::new();
        let mut manager = dir.open();
        let outside = dir.0.join("outside.json");
        fs::write(&outside, "{}").unwrap();

        assert!(manager.delete_profile("../outside").is_err());
        assert!(manager.delete_profile("nonexistent-id").is_err());
        assert!(outside.exists());
    }

    #[test]
    fn save_mapping_rebinds_atomically_and_rejects_conflicts() {
        let dir = TempDir::new();
        let mut manager = dir.open();

        let m1 = ActionMapping {
            id: "m-1".to_string(),
            name: "First".to_string(),
            midi_channel: 0,
            midi_note_or_cc: 60,
            trigger_type: TriggerType::Note,
            action: Action::TypeText { text: "one".to_string() },
        };
        let m2 = ActionMapping {
            id: "m-2".to_string(),
            name: "Second".to_string(),
            midi_channel: 0,
            midi_note_or_cc: 64,
            trigger_type: TriggerType::Note,
            action: Action::TypeText { text: "two".to_string() },
        };
        manager.save_mapping(m1.clone()).unwrap();
        manager.save_mapping(m2.clone()).unwrap();

        // Rebinding m1 onto m2's MIDI source is rejected without mutating either mapping
        let conflict = ActionMapping {
            midi_note_or_cc: 64,
            ..m1.clone()
        };
        let err = manager.save_mapping(conflict).unwrap_err();
        assert!(err.to_string().contains("Second"));
        let active = manager.get_active_profile().unwrap();
        assert_eq!(active.mappings.len(), 2);
        assert_eq!(active.get_mapping("0:note:60").unwrap().id, "m-1");
        assert_eq!(active.get_mapping("0:note:64").unwrap().id, "m-2");

        // Rebinding m1 to an unused CC source vacates the old note slot and persists
        let rebound = ActionMapping {
            midi_channel: 2,
            midi_note_or_cc: 74,
            trigger_type: TriggerType::ControlChange,
            ..m1
        };
        manager.save_mapping(rebound).unwrap();

        let reloaded = dir.open();
        let profile = reloaded.get_active_profile().unwrap();
        assert_eq!(profile.mappings.len(), 2);
        assert!(profile.get_mapping("0:note:60").is_none());
        assert_eq!(profile.get_mapping("2:cc:74").unwrap().id, "m-1");
        assert_eq!(profile.get_mapping("0:note:64").unwrap().id, "m-2");
    }
}
