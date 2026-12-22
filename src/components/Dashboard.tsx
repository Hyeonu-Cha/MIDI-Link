import { FC, useEffect, useState, useRef, useCallback } from 'react';
import { Profile, MidiEvent, MidiMessageType, TriggerType, ActionMapping } from '../types';
import { midiApi, profileApi } from '../services/api';
import { MidiSource, mappingKey } from '../utils/midi';
import { listen } from '@tauri-apps/api/event';
import { getVersion } from '@tauri-apps/api/app';
import MidiMonitor from './MidiMonitor';
import ProfileSelector from './ProfileSelector';
import MappingGrid from './MappingGrid';
import ActionEditor from './ActionEditor';
import ToastContainer, { useToast } from './Toast';

function eventToSourceKey(event: MidiEvent): string | null {
  switch (event.message_type) {
    case MidiMessageType.NoteOn:
      return mappingKey({ channel: event.channel, trigger: TriggerType.Note, number: event.data1 });
    case MidiMessageType.ControlChange:
      return mappingKey({ channel: event.channel, trigger: TriggerType.ControlChange, number: event.data1 });
    case MidiMessageType.ProgramChange:
      return mappingKey({ channel: event.channel, trigger: TriggerType.ProgramChange, number: event.data1 });
    default:
      return null;
  }
}

const Dashboard: FC = () => {
  const [midiEnabled, setMidiEnabled] = useState(false);
  const [connectedDevices, setConnectedDevices] = useState<string[]>([]);
  const [midiReconnecting, setMidiReconnecting] = useState(false);
  const [activeProfile, setActiveProfile] = useState<Profile | null>(null);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [appVersion, setAppVersion] = useState('');
  const [lastMidiEvent, setLastMidiEvent] = useState<MidiEvent | null>(null);
  const [activeSourceKey, setActiveSourceKey] = useState<string | null>(null);
  /** What the open action editor maps, or null when it is closed. */
  const [selectedSource, setSelectedSource] = useState<MidiSource | null>(null);
  const [editingMapping, setEditingMapping] = useState<ActionMapping | null>(null);
  const [triggerMidiSelector, setTriggerMidiSelector] = useState(false);
  const [mobileBenchOpen, setMobileBenchOpen] = useState(false);
  const { toasts, addToast, dismissToast } = useToast();
  const lastMidiUpdateRef = useRef(0);
  const pendingMidiRef = useRef<MidiEvent | null>(null);
  const midiRafRef = useRef<number | null>(null);
  const activeKeyTimerRef = useRef<number | null>(null);

  const applyMidiEvent = useCallback((event: MidiEvent) => {
    setLastMidiEvent(event);
    const key = eventToSourceKey(event);
    if (key) {
      setActiveSourceKey(key);
      if (activeKeyTimerRef.current !== null) window.clearTimeout(activeKeyTimerRef.current);
      activeKeyTimerRef.current = window.setTimeout(() => {
        setActiveSourceKey(null);
        activeKeyTimerRef.current = null;
      }, 600);
    }
  }, []);

  const throttledSetMidiEvent = useCallback((event: MidiEvent) => {
    const now = Date.now();
    pendingMidiRef.current = event;
    if (now - lastMidiUpdateRef.current >= 50) {
      lastMidiUpdateRef.current = now;
      applyMidiEvent(event);
      pendingMidiRef.current = null;
    } else if (!midiRafRef.current) {
      midiRafRef.current = requestAnimationFrame(() => {
        if (pendingMidiRef.current) {
          applyMidiEvent(pendingMidiRef.current);
          lastMidiUpdateRef.current = Date.now();
          pendingMidiRef.current = null;
        }
        midiRafRef.current = null;
      });
    }
  }, [applyMidiEvent]);

  useEffect(() => {
    const unlisten = listen<MidiEvent>('midi-event', (event) => {
      throttledSetMidiEvent(event.payload);
    });
    return () => {
      unlisten.then((fn) => fn());
      if (midiRafRef.current) cancelAnimationFrame(midiRafRef.current);
      if (activeKeyTimerRef.current !== null) window.clearTimeout(activeKeyTimerRef.current);
    };
  }, [throttledSetMidiEvent]);

  useEffect(() => {
    const unlisten = listen<string>('action-error', (event) => addToast(event.payload, 'error'));
    return () => { unlisten.then((fn) => fn()); };
  }, [addToast]);

  useEffect(() => {
    if (!mobileBenchOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileBenchOpen(false);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [mobileBenchOpen]);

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

  const benchSections = (
    <>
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

        <div className="rounded-panel border border-rule bg-paper-3 p-3.5 space-y-2.5">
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
    </>
  );

  return (
    <div data-testid="dashboard" className="bg-paper text-ink font-sans overflow-hidden h-screen flex flex-col">

      {/* Top Utility Bar */}
      <header data-testid="dashboard-header" className="flex justify-between items-center w-full px-4 md:px-6 h-14 bg-paper-2 border-b border-rule flex-shrink-0 gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            aria-label="Toggle hardware panel"
            aria-expanded={mobileBenchOpen}
            className="md:hidden h-9 w-9 inline-flex items-center justify-center rounded-control border border-rule-2 text-ink-2 hover:text-ink hover:border-muted transition-colors"
            onClick={() => setMobileBenchOpen((open) => !open)}
          >
            <span className="material-symbols-outlined text-lg" aria-hidden="true">
              {mobileBenchOpen ? 'close' : 'tune'}
            </span>
          </button>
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
          {benchSections}
        </aside>

        {/* Slide-over Bench Drawer (< md) */}
        {mobileBenchOpen && (
          <div className="md:hidden fixed inset-0 z-40 flex bg-scrim" onClick={() => setMobileBenchOpen(false)}>
            <div
              className="flex flex-col h-full w-72 max-w-[85vw] bg-paper-2 border-r border-rule overflow-y-auto"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between px-4 h-14 border-b border-rule flex-shrink-0">
                <span className="text-sm font-medium text-ink">Hardware & profiles</span>
                <button
                  type="button"
                  aria-label="Close hardware panel"
                  className="h-8 w-8 inline-flex items-center justify-center rounded-control text-muted hover:text-ink transition-colors"
                  onClick={() => setMobileBenchOpen(false)}
                >
                  <span className="material-symbols-outlined text-lg" aria-hidden="true">close</span>
                </button>
              </div>
              <div className="flex flex-col flex-1">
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
                      type="button"
                      className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-control border border-rule-2 bg-paper-2 text-ink-2 hover:text-ink text-xs font-medium whitespace-nowrap transition-colors disabled:opacity-55 disabled:cursor-not-allowed"
                      onClick={handleReconnectMidi}
                      disabled={midiReconnecting}
                    >
                      <span className={`material-symbols-outlined text-sm ${midiReconnecting ? 'animate-spin' : ''}`} aria-hidden="true">refresh</span>
                      <span>{midiReconnecting ? 'Reconnecting…' : 'Reconnect'}</span>
                    </button>
                  </div>
                  <div className="rounded-panel border border-rule bg-paper-3 p-3.5 space-y-2.5">
                    <span className="text-xs font-medium text-muted block">Live MIDI</span>
                    <MidiMonitor lastEvent={lastMidiEvent} />
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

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
              activeSourceKey={activeSourceKey}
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
