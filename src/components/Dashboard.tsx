import { FC, useEffect, useState, useRef, useCallback } from 'react';
import { Profile, MidiEvent, ActionMapping } from '../types';
import { midiApi, profileApi } from '../services/api';
import { MidiSource, eventToMidiSource, mappingKey } from '../utils/midi';
import { listen } from '@tauri-apps/api/event';
import { getVersion } from '@tauri-apps/api/app';
import MidiMonitor from './MidiMonitor';
import ProfileSelector from './ProfileSelector';
import MappingGrid from './MappingGrid';
import ActionEditor from './ActionEditor';
import ToastContainer, { useToast } from './Toast';

function eventToSourceKey(event: MidiEvent): string | null {
  const source = eventToMidiSource(event);
  return source ? mappingKey(source) : null;
}

const Dashboard: FC = () => {
  const [midiEnabled, setMidiEnabled] = useState(false);
  const [connectedDevices, setConnectedDevices] = useState<string[]>([]);
  const [midiReconnecting, setMidiReconnecting] = useState(false);
  const [activeProfile, setActiveProfile] = useState<Profile | null>(null);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [appVersion, setAppVersion] = useState('');
  const [lastMidiEvent, setLastMidiEvent] = useState<MidiEvent | null>(null);
  /** Mapping keys of the controls played in the last moment. A chord has several. */
  const [activeSourceKeys, setActiveSourceKeys] = useState<ReadonlySet<string>>(new Set());
  /** What the open action editor maps, or null when it is closed. */
  const [selectedSource, setSelectedSource] = useState<MidiSource | null>(null);
  const [editingMapping, setEditingMapping] = useState<ActionMapping | null>(null);
  const [triggerMidiSelector, setTriggerMidiSelector] = useState(false);
  const { toasts, addToast, dismissToast } = useToast();
  const lastMidiUpdateRef = useRef(0);
  const pendingMidiRef = useRef<MidiEvent | null>(null);
  const midiRafRef = useRef<number | null>(null);
  const activeKeyTimersRef = useRef(new Map<string, number>());
  const midiListenersRef = useRef(new Set<(event: MidiEvent) => void>());

  const subscribeMidi = useCallback((listener: (event: MidiEvent) => void) => {
    midiListenersRef.current.add(listener);
    return () => { midiListenersRef.current.delete(listener); };
  }, []);

  const highlightSource = useCallback((event: MidiEvent) => {
    const key = eventToSourceKey(event);
    if (!key) return;
    const timers = activeKeyTimersRef.current;
    window.clearTimeout(timers.get(key));
    timers.set(key, window.setTimeout(() => {
      timers.delete(key);
      setActiveSourceKeys((keys) => new Set([...keys].filter((k) => k !== key)));
    }, 600));
    setActiveSourceKeys((keys) => (keys.has(key) ? keys : new Set(keys).add(key)));
  }, []);

  const throttledSetMidiEvent = useCallback((event: MidiEvent) => {
    const now = Date.now();
    pendingMidiRef.current = event;
    if (now - lastMidiUpdateRef.current >= 50) {
      lastMidiUpdateRef.current = now;
      setLastMidiEvent(event);
      pendingMidiRef.current = null;
    } else if (!midiRafRef.current) {
      midiRafRef.current = requestAnimationFrame(() => {
        if (pendingMidiRef.current) {
          setLastMidiEvent(pendingMidiRef.current);
          lastMidiUpdateRef.current = Date.now();
          pendingMidiRef.current = null;
        }
        midiRafRef.current = null;
      });
    }
  }, []);

  useEffect(() => {
    const timers = activeKeyTimersRef.current;
    const unlisten = listen<MidiEvent>('midi-event', (event) => {
      // Not throttled: the throttle drops events, which would skip notes in a chord.
      midiListenersRef.current.forEach((listener) => listener(event.payload));
      highlightSource(event.payload);
      throttledSetMidiEvent(event.payload);
    });
    return () => {
      unlisten.then((fn) => fn());
      if (midiRafRef.current) cancelAnimationFrame(midiRafRef.current);
      timers.forEach((timer) => window.clearTimeout(timer));
      timers.clear();
    };
  }, [highlightSource, throttledSetMidiEvent]);

  useEffect(() => {
    const unlisten = listen<string>('action-error', (event) => addToast(event.payload, 'error'));
    return () => { unlisten.then((fn) => fn()); };
  }, [addToast]);

  const refreshProfiles = async () => {
    try {
      setProfiles(await profileApi.getProfiles());
      setActiveProfile(await profileApi.getActiveProfile());
    } catch (error) {
      console.error('Failed to load profiles:', error);
      addToast('Failed to load profiles.', 'error');
    }
  };

  const enableMidi = async () => {
    try {
      const devices = await midiApi.initializeMidi();
      const list = Array.isArray(devices) ? devices : [];
      setConnectedDevices(list);
      setMidiEnabled(list.length > 0);
    } catch (error) {
      console.error('Failed to enable MIDI:', error);
      addToast(`Failed to enable MIDI: ${error}`, 'error');
      setConnectedDevices([]);
      setMidiEnabled(false);
    }
  };

  // These are independent, so a MIDI problem does not stop profiles from loading.
  useEffect(() => {
    getVersion().then((version) => setAppVersion(`v${version}`)).catch(console.error);
    profileApi.getProfileLoadErrors()
      .then((errors) => errors?.forEach((message) => addToast(message, 'error')))
      .catch(console.error);
    refreshProfiles();
    enableMidi();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleProfileChange = async (profileId: string) => {
    try {
      await profileApi.setActiveProfile(profileId);
      const active = await profileApi.getActiveProfile();
      setActiveProfile(active);
    } catch (error) {
      console.error('Failed to set active profile:', error);
      addToast('Failed to switch profile.', 'error');
    }
  };

  const handleEditMapping = (mapping: ActionMapping) => {
    setEditingMapping(mapping);
    setSelectedSource({
      channel: mapping.midi_channel,
      trigger: mapping.trigger_type,
      number: mapping.midi_note_or_cc,
    });
  };

  const closeActionEditor = () => {
    setSelectedSource(null);
    setEditingMapping(null);
  };

  const handleDeleteMapping = async (mappingId: string) => {
    try {
      await profileApi.deleteMapping(mappingId);
      const active = await profileApi.getActiveProfile();
      setActiveProfile(active);
    } catch (error) {
      console.error('Failed to delete mapping:', error);
      addToast('Failed to delete mapping.', 'error');
    }
  };

  const handleToggleMidi = async () => {
    if (!midiEnabled) return enableMidi();
    try {
      await midiApi.stopMidi();
      setConnectedDevices([]);
      setMidiEnabled(false);
    } catch (error) {
      console.error('Failed to disable MIDI:', error);
      addToast('Failed to disable MIDI.', 'error');
    }
  };

  const handleReconnectMidi = async () => {
    setMidiReconnecting(true);
    try {
      const devices = await midiApi.reconnectMidi();
      const list = Array.isArray(devices) ? devices : [];
      setConnectedDevices(list);
      setMidiEnabled(list.length > 0);
    } catch (error) {
      console.error('Failed to reconnect MIDI:', error);
      addToast('Failed to reconnect MIDI devices.', 'error');
      setConnectedDevices([]);
      setMidiEnabled(false);
    } finally {
      setMidiReconnecting(false);
    }
  };

  const totalMappings = activeProfile ? Object.keys(activeProfile.mappings).length : 0;
  const deviceLabel =
    midiEnabled && connectedDevices.length > 0
      ? connectedDevices.length > 1
        ? `${connectedDevices[0]} +${connectedDevices.length - 1}`
        : connectedDevices[0]
      : midiEnabled
        ? 'MIDI connected'
        : 'No MIDI device';

  return (
    <div data-testid="dashboard" className="bg-paper text-ink font-sans overflow-hidden h-screen flex flex-col">

      {/* Top Utility Bar */}
      <header data-testid="dashboard-header" className="flex justify-between items-center w-full px-4 md:px-6 h-14 bg-paper-2 border-b border-rule flex-shrink-0 gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <h1 data-testid="app-title" className="text-base font-medium tracking-tight text-ink whitespace-nowrap">MIDI-Link</h1>
          {appVersion && (
            <span data-testid="version-display" className="measured text-xs text-muted whitespace-nowrap">
              {appVersion}
            </span>
          )}
        </div>

        <div className="flex items-center gap-3 min-w-0">
          <div
            role="status"
            className={`inline-flex items-center gap-2 h-8 px-2.5 rounded-chip border text-xs font-medium min-w-0 max-w-[220px] ${
              midiEnabled
                ? 'bg-cool-soft text-cool border-rule-2'
                : 'bg-paper-3 text-muted border-rule'
            }`}
            title={connectedDevices.length > 0 ? connectedDevices.join(', ') : 'No MIDI device connected'}
          >
            <span className="material-symbols-outlined text-sm" aria-hidden="true">
              {midiEnabled ? 'piano' : 'link_off'}
            </span>
            <span className="truncate">{deviceLabel}</span>
          </div>

          <button
            data-testid="midi-toggle"
            data-midi-enabled={midiEnabled ? 'true' : 'false'}
            type="button"
            className={`h-9 w-9 inline-flex items-center justify-center rounded-control border transition-colors flex-shrink-0 ${
              midiEnabled
                ? 'border-rule-2 bg-paper-3 text-cool hover:border-cool'
                : 'border-rule-2 bg-paper-2 text-muted hover:text-ink hover:border-muted'
            }`}
            onClick={handleToggleMidi}
            title={midiEnabled ? 'Disable MIDI' : 'Enable MIDI'}
            aria-label={midiEnabled ? 'Disable MIDI' : 'Enable MIDI'}
          >
            <span className="material-symbols-outlined text-lg" aria-hidden="true">
              settings_input_component
            </span>
          </button>
        </div>
      </header>

      <div data-testid="dashboard-content" className="flex flex-1 overflow-hidden">

        {/* Persistent Hardware & Profile Bench (md+) */}
        <aside data-testid="left-panel" className="hidden md:flex flex-col h-full w-64 bg-paper-2 border-r border-rule flex-shrink-0 overflow-y-auto">
          <div className="p-4 space-y-3">
            <h2 className="text-xs font-medium text-muted">Profile Select</h2>
            <ProfileSelector
              profiles={profiles}
              activeProfile={activeProfile}
              onProfileChange={handleProfileChange}
              onProfilesChanged={refreshProfiles}
            />
          </div>

          <div className="mt-auto border-t border-rule p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted">Hardware</span>
              <button
                data-testid="reconnect-btn"
                type="button"
                className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-control border border-rule-2 bg-paper-2 text-ink-2 hover:text-ink hover:border-muted text-xs font-medium whitespace-nowrap transition-colors disabled:opacity-55 disabled:cursor-not-allowed"
                onClick={handleReconnectMidi}
                disabled={midiReconnecting}
              >
                <span className={`material-symbols-outlined text-sm ${midiReconnecting ? 'animate-spin' : ''}`} aria-hidden="true">refresh</span>
                <span>{midiReconnecting ? 'Reconnecting…' : 'Reconnect'}</span>
              </button>
            </div>

            <div data-testid="midi-monitor" className="rounded-panel border border-rule bg-paper-3 p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-muted">Live MIDI</span>
                {lastMidiEvent && (
                  <span className="measured text-xs text-cool">
                    Ch {String(lastMidiEvent.channel + 1).padStart(2, '0')}
                  </span>
                )}
              </div>
              <MidiMonitor lastEvent={lastMidiEvent} />
            </div>
          </div>
        </aside>

        {/* Main Patchbay Workspace */}
        <main data-testid="main-panel" className="flex-1 overflow-y-auto bg-paper p-6 lg:p-8">
          <div className="max-w-5xl mx-auto space-y-6">

            <div className="flex flex-wrap items-end justify-between gap-4 border-b border-rule pb-5">
              <div className="min-w-0 space-y-1">
                <h2 className="text-xl font-medium tracking-tight text-ink">
                  {activeProfile ? activeProfile.name : 'Mappings'}
                </h2>
                <p className="text-sm text-muted">
                  {activeProfile
                    ? activeProfile.description
                      ? `${activeProfile.description} (${totalMappings} mapping${totalMappings !== 1 ? 's' : ''})`
                      : `${totalMappings} mapping${totalMappings !== 1 ? 's' : ''} configured`
                    : 'Select or create a profile in the left panel to begin.'}
                </p>
              </div>
              <button
                data-testid="new-mapping-btn"
                type="button"
                disabled={!activeProfile}
                title={activeProfile ? undefined : 'Select or create a profile first'}
                className="inline-flex items-center gap-2 h-9 px-4 rounded-control bg-accent text-accent-ink hover:opacity-90 active:opacity-80 text-sm font-medium whitespace-nowrap transition-opacity disabled:opacity-55 disabled:cursor-not-allowed"
                onClick={() => { setEditingMapping(null); setTriggerMidiSelector(true); }}
              >
                <span className="material-symbols-outlined text-base" aria-hidden="true">add</span>
                <span>New mapping</span>
              </button>
            </div>

            <MappingGrid
              profile={activeProfile}
              activeSourceKeys={activeSourceKeys}
              midiEnabled={midiEnabled}
              subscribeMidi={subscribeMidi}
              onCreateMapping={setSelectedSource}
              onEditMapping={handleEditMapping}
              onDeleteMapping={handleDeleteMapping}
              requestSelector={triggerMidiSelector}
              onSelectorRequested={() => setTriggerMidiSelector(false)}
            />

          </div>
        </main>
      </div>

      {selectedSource && (
        <ActionEditor
          source={selectedSource}
          profile={activeProfile}
          editingMapping={editingMapping}
          midiEnabled={midiEnabled}
          subscribeMidi={subscribeMidi}
          onClose={closeActionEditor}
          onSave={async () => {
            await refreshProfiles();
            closeActionEditor();
          }}
        />
      )}

      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
};

export default Dashboard;
