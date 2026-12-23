// ─── Tauri v2 IPC mock ────────────────────────────────────────────────────────

/**
 * Runs in the page through `addInitScript`, so it cannot use anything outside itself.
 * Tests control it with `window.tauriTest`:
 *   emit(event, payload)  deliver a backend event to the app
 *   fail[command] = msg   make a command reject
 *   calls                 every [command, args] invoked
 */
export function tauriMock() {
  const store: {
    profiles: Record<string, {
      id: string; name: string; description: string;
      mappings: Record<string, unknown>; smart_switch_rules: unknown[];
    }>;
    activeProfileId: string | null;
  } = { profiles: {}, activeProfileId: null };

  const callbacks: ((v: unknown) => void)[] = [];
  let listeners: { event: string; id: number }[] = [];
  const test = {
    calls: [] as [string, Record<string, unknown>][],
    fail: {} as Record<string, string>,
    emit(event: string, payload: unknown) {
      listeners.filter((l) => l.event === event).forEach((l) => callbacks[l.id]({ event, id: l.id, payload }));
    },
  };
  (window as unknown as { tauriTest: unknown }).tauriTest = test;
  (window as unknown as { __TAURI_EVENT_PLUGIN_INTERNALS__: unknown }).__TAURI_EVENT_PLUGIN_INTERNALS__ = {
    unregisterListener(_event: string, id: number) { listeners = listeners.filter((l) => l.id !== id); },
  };

  function uuid() {
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
      const r = (Math.random() * 16) | 0;
      return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
    });
  }

  const handlers: Record<string, (args: Record<string, unknown>) => unknown> = {
    initialize_midi: () => ['Mock MIDI Device'],
    get_midi_devices: () => ['Mock MIDI Device'],
    reconnect_midi: () => ['Mock MIDI Device'],
    'plugin:app|version': () => '0.2.0-test',
    'plugin:app|name': () => 'MIDI-Link',
    get_profiles: () => Object.values(store.profiles),
    get_active_profile: () =>
      store.activeProfileId ? { ...store.profiles[store.activeProfileId] } : null,
    create_profile: (a) => {
      const id = uuid();
      store.profiles[id] = {
        id,
        name: a.name as string,
        description: (a.description as string) || '',
        mappings: {},
        smart_switch_rules: [],
      };
      store.activeProfileId = id;
      return id;
    },
    set_active_profile: (a) => {
      store.activeProfileId = a.profileId as string;
      return null;
    },
    delete_profile: (a) => {
      delete store.profiles[a.profileId as string];
      if (store.activeProfileId === a.profileId) {
        store.activeProfileId = Object.keys(store.profiles)[0] ?? null;
      }
      return null;
    },
    add_mapping_to_profile: (a) => {
      const m = a.mapping as { id: string; name: string; midi_channel: number; midi_note_or_cc: number; trigger_type: string };
      if (store.activeProfileId) {
        const mappings = store.profiles[store.activeProfileId].mappings as Record<string, { id: string; name: string }>;
        const type = { Note: 'note', ControlChange: 'cc', ProgramChange: 'pc' }[m.trigger_type];
        const key = `${m.midi_channel}:${type}:${m.midi_note_or_cc}`;
        const existing = mappings[key];
        if (existing && existing.id !== m.id) {
          throw `MIDI source is already used by "${existing.name}"`;
        }
        for (const [k, v] of Object.entries(mappings)) {
          if (v.id === m.id) delete mappings[k];
        }
        mappings[key] = m;
      }
      return null;
    },
    delete_mapping: (a) => {
      for (const p of Object.values(store.profiles)) {
        for (const [k, v] of Object.entries(p.mappings)) {
          if ((v as { id: string }).id === a.mappingId) {
            delete p.mappings[k];
            break;
          }
        }
      }
      return null;
    },
    stop_midi: () => null,
    set_midi_learn_mode: () => null,
    get_cursor_position: () => [100, 200],
    get_profile_load_errors: () => [],
    check_profile_security: () => [],
    import_profile: () => uuid(),
    export_profile: () => null,
    'plugin:event|listen': (a) => {
      listeners.push({ event: a.event as string, id: a.handler as number });
      return a.handler;
    },
    'plugin:dialog|open': () => '/mock/path/file.json',
    'plugin:dialog|save': () => '/mock/path/export.json',
    'plugin:opener|open_url': () => null,
  };

  (window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = {
    invoke(cmd: string, args: Record<string, unknown> = {}) {
      return Promise.resolve().then(() => {
        test.calls.push([cmd, args]);
        if (test.fail[cmd]) throw test.fail[cmd];
        const h = handlers[cmd];
        return h ? h(args) : null;
      });
    },
    transformCallback(fn: (v: unknown) => void) { callbacks.push(fn); return callbacks.length - 1; },
    unregisterCallback() {},
    convertFileSrc: (p: string) => p,
    metadata: {
      currentWindow: { label: 'main' },
      currentWebview: { label: 'main', windowLabel: 'main' },
    },
  };
}
