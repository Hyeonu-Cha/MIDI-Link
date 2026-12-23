import { invoke } from '@tauri-apps/api/core';
import { Profile, ActionMapping } from '../types';

export const midiApi = {
  async initializeMidi(): Promise<string[]> {
    return await invoke('initialize_midi');
  },

  async getMidiDevices(): Promise<string[]> {
    return await invoke('get_midi_devices');
  },

  async reconnectMidi(): Promise<string[]> {
    return await invoke('reconnect_midi');
  },

  async stopMidi(): Promise<void> {
    return await invoke('stop_midi');
  },

  async setMidiLearnMode(enabled: boolean): Promise<void> {
    return await invoke('set_midi_learn_mode', { enabled });
  },
};

export const actionApi = {
  /** Absolute screen position, in the coordinates mouse click actions use. */
  async getCursorPosition(): Promise<[number, number]> {
    return await invoke('get_cursor_position');
  },
};

export const profileApi = {
  async createProfile(name: string, description?: string): Promise<string> {
    return await invoke('create_profile', { name, description });
  },

  async getProfiles(): Promise<Profile[]> {
    return await invoke('get_profiles');
  },

  /** Problems found while loading saved profiles at startup. */
  async getProfileLoadErrors(): Promise<string[]> {
    return await invoke('get_profile_load_errors');
  },

  async setActiveProfile(profileId: string): Promise<void> {
    return await invoke('set_active_profile', { profileId });
  },

  async addMappingToProfile(mapping: ActionMapping): Promise<void> {
    return await invoke('add_mapping_to_profile', { mapping });
  },

  async getActiveProfile(): Promise<Profile | null> {
    return await invoke('get_active_profile');
  },

  async deleteMapping(mappingId: string): Promise<void> {
    return await invoke('delete_mapping', { mappingId });
  },

  async deleteProfile(profileId: string): Promise<void> {
    return await invoke('delete_profile', { profileId });
  },

  async checkProfileSecurity(importPath: string): Promise<string[]> {
    return await invoke('check_profile_security', { importPath });
  },

  async importProfile(importPath: string): Promise<string> {
    return await invoke('import_profile', { importPath });
  },

  async exportProfile(profileId: string, exportPath: string): Promise<void> {
    return await invoke('export_profile', { profileId, exportPath });
  },
};
