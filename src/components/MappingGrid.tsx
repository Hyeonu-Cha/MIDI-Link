import { FC, useState, useEffect, useRef } from 'react';
import { Profile, ActionMapping, Action, MidiEvent, TriggerType } from '../types';
import { midiApi } from '../services/api';
import { MidiSource, TRIGGER_LABELS, eventToMidiSource, mappingKey, sourceLabel } from '../utils/midi';
import { useModalFocus } from '../hooks/useModalFocus';

interface MappingGridProps {
  profile: Profile | null;
  activeSourceKeys?: ReadonlySet<string>;
  midiEnabled?: boolean;
  subscribeMidi?: (listener: (event: MidiEvent) => void) => () => void;
  onCreateMapping: (source: MidiSource) => void;
  onEditMapping?: (mapping: ActionMapping) => void;
  onDeleteMapping?: (mappingId: string) => void;
  requestSelector?: boolean;
  onSelectorRequested?: () => void;
}

interface ActionInfo {
  icon: string;
  category: string;
  description: string;
  measured?: boolean;
}

function getActionInfo(action: Action): ActionInfo {
  if ('KeyboardShortcut' in action) {
    const { keys, modifiers } = action.KeyboardShortcut;
    return {
      icon: 'keyboard',
      category: 'Keyboard shortcut',
      description: [...modifiers, ...keys].join(' + ') || 'No keys set',
      measured: true,
    };
  }
  if ('LaunchApplication' in action) {
    const name = action.LaunchApplication.path.split(/[/\\]/).pop() || 'app';
    return {
      icon: 'launch',
      category: 'Application',
      description: name,
      measured: true,
    };
  }
  if ('OpenUrl' in action) {
    return {
      icon: 'open_in_browser',
      category: 'URL',
      description: action.OpenUrl.url || 'No URL set',
      measured: true,
    };
  }
  if ('TypeText' in action) {
    const preview = action.TypeText.text.length > 24 ? action.TypeText.text.slice(0, 24) + '…' : action.TypeText.text;
    return {
      icon: 'keyboard_alt',
      category: 'Type text',
      description: `"${preview}"`,
    };
  }
  if ('MouseClick' in action) {
    const { button, x, y } = action.MouseClick;
    return {
      icon: 'mouse',
      category: 'Mouse click',
      description: `${button} click at (${x}, ${y})`,
      measured: true,
    };
  }
  if ('SystemCommand' in action) {
    const label = action.SystemCommand.command_type.replace(/([A-Z])/g, ' $1').trim();
    return {
      icon: 'bolt',
      category: 'System command',
      description: label,
    };
  }
  if ('MultiStepMacro' in action) {
    const n = action.MultiStepMacro.steps.length;
    return {
      icon: 'layers',
      category: 'Macro',
      description: `${n} step${n !== 1 ? 's' : ''}`,
    };
  }
  if ('ScriptExecution' in action) {
    return {
      icon: 'terminal',
      category: 'Script',
      description: `${action.ScriptExecution.script_type} script`,
    };
  }
  return {
    icon: 'settings',
    category: 'Unknown',
    description: 'Unknown action',
  };
}

const MappingGrid: FC<MappingGridProps> = ({
  profile,
  activeSourceKeys,
  midiEnabled = false,
  subscribeMidi,
  onCreateMapping,
  onEditMapping,
  onDeleteMapping,
  requestSelector,
  onSelectorRequested,
}) => {
  const [showMidiSelector, setShowMidiSelector] = useState(false);
  const [selectedChannel, setSelectedChannel] = useState(1);
  const [selectedTrigger, setSelectedTrigger] = useState(TriggerType.Note);
  const [selectedMidiValue, setSelectedMidiValue] = useState(60);
  const [midiError, setMidiError] = useState('');
  const [isLearning, setIsLearning] = useState(false);
  const [learnedSource, setLearnedSource] = useState('');
  const [confirmDelete, setConfirmDelete] = useState<ActionMapping | null>(null);
  const deleteDialogRef = useRef<HTMLDivElement>(null);
  const selectorDialogRef = useRef<HTMLDivElement>(null);

  const openMidiSelector = () => {
    setShowMidiSelector(true);
    setMidiError('');
    setIsLearning(false);
    setLearnedSource('');
  };

  const closeMidiSelector = () => {
    setShowMidiSelector(false);
    setIsLearning(false);
    setLearnedSource('');
  };

  useModalFocus(Boolean(confirmDelete), deleteDialogRef);
  useModalFocus(showMidiSelector, selectorDialogRef);

  useEffect(() => {
    if (requestSelector) {
      openMidiSelector();
      onSelectorRequested?.();
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestSelector]);

  useEffect(() => {
    if (!showMidiSelector || !isLearning || !subscribeMidi) return;
    midiApi.setMidiLearnMode(true).catch(console.error);
    const unsubscribe = subscribeMidi((event) => {
      const source = eventToMidiSource(event);
      if (!source) return;
      setSelectedChannel(source.channel + 1);
      setSelectedTrigger(source.trigger);
      setSelectedMidiValue(source.number);
      setIsLearning(false);
      const existing = profile?.mappings[mappingKey(source)];
      if (existing) {
        setLearnedSource('');
        setMidiError(`${sourceLabel(source)} is already used by "${existing.name}".`);
      } else {
        setMidiError('');
        setLearnedSource(sourceLabel(source));
      }
    });
    return () => {
      unsubscribe();
      midiApi.setMidiLearnMode(false).catch(console.error);
    };
  }, [showMidiSelector, isLearning, subscribeMidi, profile]);

  useEffect(() => {
    if (!showMidiSelector && !confirmDelete) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (showMidiSelector) {
          if (isLearning) {
            setIsLearning(false);
          } else {
            closeMidiSelector();
          }
        }
        if (confirmDelete) setConfirmDelete(null);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [showMidiSelector, confirmDelete, isLearning]);

  const handleManualMapping = () => {
    const inRange = (n: number, min: number, max: number) => Number.isInteger(n) && n >= min && n <= max;
    if (!inRange(selectedChannel, 1, 16)) {
      setMidiError('Channel must be between 1 and 16.');
      return;
    }
    if (!inRange(selectedMidiValue, 0, 127)) {
      setMidiError('Value must be between 0 and 127.');
      return;
    }
    const source: MidiSource = { channel: selectedChannel - 1, trigger: selectedTrigger, number: selectedMidiValue };
    const existing = profile?.mappings[mappingKey(source)];
    if (existing) {
      setMidiError(`${sourceLabel(source)} is already used by "${existing.name}".`);
      return;
    }
    onCreateMapping(source);
    closeMidiSelector();
    setMidiError('');
  };

  if (!profile) {
    return (
      <div data-testid="no-profile" className="rounded-panel border border-rule bg-paper-2 flex flex-col items-center justify-center py-20 px-6 text-center gap-2">
        <span className="material-symbols-outlined text-3xl text-muted mb-1" aria-hidden="true">settings_input_component</span>
        <p className="text-ink font-medium text-base">No profile selected</p>
        <p className="text-muted text-sm">Select or create a profile to start mapping controls.</p>
      </div>
    );
  }

  const mappings = Object.values(profile.mappings).sort((a, b) =>
    a.midi_channel !== b.midi_channel
      ? a.midi_channel - b.midi_channel
      : a.midi_note_or_cc - b.midi_note_or_cc || a.trigger_type.localeCompare(b.trigger_type)
  );
  // Expand the Add Mapping cell so the final row has no exposed hairline gap block.
  const mdSpan = mappings.length % 2 === 0 ? 'md:col-span-2' : 'md:col-span-1';
  const lgSpan =
    mappings.length % 3 === 0
      ? 'lg:col-span-3'
      : mappings.length % 3 === 1
        ? 'lg:col-span-2'
        : 'lg:col-span-1';

  return (
    <>
      <div data-testid="mapping-grid" className="patchbay-grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3">

        {mappings.map((mapping) => {
          const info = getActionInfo(mapping.action);
          const source: MidiSource = {
            channel: mapping.midi_channel,
            trigger: mapping.trigger_type,
            number: mapping.midi_note_or_cc,
          };
          const isTriggered = activeSourceKeys?.has(mappingKey(source)) ?? false;

          return (
            <div
              data-testid="mapping-card"
              data-active={isTriggered}
              key={mapping.id}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.target !== e.currentTarget) return;
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onEditMapping?.(mapping);
                }
              }}
              className={`group relative flex flex-col justify-between gap-4 p-5 cursor-pointer transition-colors duration-150 min-h-[144px] ${
                isTriggered
                  ? 'bg-cool-soft'
                  : 'bg-paper-2 hover:bg-paper-3'
              }`}
              onClick={() => onEditMapping?.(mapping)}
            >
              <div className="flex items-start justify-between gap-2">
                <span className="measured text-xs text-cool bg-cool-soft border border-rule px-2 py-0.5 rounded-chip whitespace-nowrap">
                  {sourceLabel(source)}
                </span>
                <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity">
                  <button
                    data-testid="mapping-edit-btn"
                    type="button"
                    className="h-7 w-7 inline-flex items-center justify-center rounded-control text-muted hover:text-ink hover:bg-paper-2 transition-colors"
                    onClick={(e) => { e.stopPropagation(); onEditMapping?.(mapping); }}
                    title="Edit"
                    aria-label={`Edit ${mapping.name}`}
                  >
                    <span className="material-symbols-outlined text-base" aria-hidden="true">edit</span>
                  </button>
                  <button
                    data-testid="mapping-delete-btn"
                    type="button"
                    className="h-7 w-7 inline-flex items-center justify-center rounded-control text-muted hover:text-bad hover:bg-bad-soft transition-colors"
                    onClick={(e) => { e.stopPropagation(); setConfirmDelete(mapping); }}
                    title="Delete"
                    aria-label={`Delete ${mapping.name}`}
                  >
                    <span className="material-symbols-outlined text-base" aria-hidden="true">delete</span>
                  </button>
                </div>
              </div>

              <div className="space-y-1 min-w-0">
                <h3 className="text-base font-medium text-ink leading-snug truncate">{mapping.name}</h3>
                <p className={`text-xs text-ink-2 truncate ${info.measured ? 'measured' : ''}`}>
                  {info.description}
                </p>
              </div>

              <div className="flex items-center justify-between gap-2 pt-3 border-t border-rule text-xs text-muted">
                <span className="inline-flex items-center gap-1.5 min-w-0">
                  <span className="material-symbols-outlined text-sm" aria-hidden="true">{info.icon}</span>
                  <span className="truncate">{info.category}</span>
                </span>
                {mapping.trigger_type === TriggerType.ControlChange && (
                  <span className="measured text-xs text-muted whitespace-nowrap">&ge; 64</span>
                )}
              </div>
            </div>
          );
        })}

        {/* Add Mapping cell integrated into the patchbay grid */}
        <button
          data-testid="mapping-slot-empty"
          type="button"
          className={`bg-paper-2 hover:bg-paper-3 p-5 flex flex-col items-center justify-center gap-1.5 min-h-[144px] cursor-pointer transition-colors text-muted hover:text-ink ${mdSpan} ${lgSpan}`}
          onClick={openMidiSelector}
        >
          <span className="material-symbols-outlined text-2xl" aria-hidden="true">add</span>
          <span className="text-sm font-medium text-ink-2">Add Mapping</span>
          <span className="text-xs text-muted">Assign a note, CC, or program change</span>
        </button>
      </div>

      {/* Delete Confirmation Modal */}
      {confirmDelete && (
        <div
          data-testid="mapping-delete-modal-overlay"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-scrim"
        >
          <div
            ref={deleteDialogRef}
            data-testid="mapping-delete-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-mapping-heading"
            tabIndex={-1}
            className="w-full max-w-sm bg-paper-2 rounded-panel border border-rule-2 overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-rule flex justify-between items-center">
              <h3 id="delete-mapping-heading" className="text-base font-medium text-ink">Delete Mapping</h3>
              <button
                type="button"
                aria-label="Close modal"
                className="h-8 w-8 inline-flex items-center justify-center rounded-control text-muted hover:text-ink transition-colors"
                onClick={() => setConfirmDelete(null)}
              >
                <span className="material-symbols-outlined text-lg" aria-hidden="true">close</span>
              </button>
            </div>
            <div className="p-5 space-y-5">
              <div className="space-y-1">
                <p className="text-sm text-ink-2">
                  Are you sure you want to delete <span className="font-medium text-ink">“{confirmDelete.name}”</span>?
                </p>
                <p className="text-xs text-muted">This cannot be undone.</p>
              </div>
              <div className="flex gap-2 justify-end">
                <button
                  data-testid="mapping-delete-cancel"
                  type="button"
                  className="h-9 px-4 rounded-control border border-rule-2 bg-paper-2 text-ink-2 hover:text-ink hover:border-muted text-sm font-medium whitespace-nowrap transition-colors"
                  onClick={() => setConfirmDelete(null)}
                >
                  Cancel
                </button>
                <button
                  data-testid="mapping-delete-confirm"
                  type="button"
                  className="h-9 px-4 rounded-control bg-bad-soft text-bad border border-bad hover:opacity-90 text-sm font-medium whitespace-nowrap transition-opacity"
                  onClick={() => { onDeleteMapping?.(confirmDelete.id); setConfirmDelete(null); }}
                >
                  Delete
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MIDI Source Selector Modal */}
      {showMidiSelector && (
        <div
          data-testid="midi-selector-modal-overlay"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-scrim"
        >
          <div
            ref={selectorDialogRef}
            data-testid="midi-selector-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="assign-midi-heading"
            tabIndex={-1}
            className="w-full max-w-sm bg-paper-2 rounded-panel border border-rule-2 overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-rule flex justify-between items-center">
              <h3 id="assign-midi-heading" className="text-base font-medium text-ink">Assign MIDI Source</h3>
              <button
                type="button"
                aria-label="Close modal"
                className="h-8 w-8 inline-flex items-center justify-center rounded-control text-muted hover:text-ink transition-colors"
                onClick={closeMidiSelector}
              >
                <span className="material-symbols-outlined text-lg" aria-hidden="true">close</span>
              </button>
            </div>
            <div className="p-5 space-y-4">
              <div className="space-y-1.5">
                <button
                  data-testid="midi-learn-btn"
                  type="button"
                  disabled={!midiEnabled || !subscribeMidi}
                  aria-pressed={isLearning}
                  title={midiEnabled ? 'Press a MIDI key, pad, button or knob to fill in these fields' : 'Connect a MIDI device to use Learn mode'}
                  onClick={() => {
                    setMidiError('');
                    setLearnedSource('');
                    setIsLearning((prev) => !prev);
                  }}
                  className={`w-full h-9 px-3 inline-flex items-center justify-center gap-2 rounded-control border text-sm font-medium transition-colors disabled:opacity-55 disabled:cursor-not-allowed ${
                    isLearning
                      ? 'bg-cool-soft border-cool text-cool'
                      : 'bg-paper-3 border-rule-2 text-ink-2 hover:text-ink hover:border-muted'
                  }`}
                >
                  <span className="material-symbols-outlined text-base" aria-hidden="true">
                    {isLearning ? 'sensors' : 'piano'}
                  </span>
                  <span>{isLearning ? 'Listening — press a MIDI control…' : 'Learn from MIDI'}</span>
                </button>
                {learnedSource && (
                  <p data-testid="midi-learn-status" role="status" className="text-xs text-cool">
                    Captured <span className="measured">{learnedSource}</span>. Click Assign to continue.
                  </p>
                )}
              </div>
              <div className="space-y-1.5">
                <label htmlFor="midi-channel" className="block text-xs font-medium text-muted">MIDI channel (1 to 16)</label>
                <input
                  id="midi-channel"
                  data-testid="midi-channel-input"
                  type="number"
                  min="1"
                  max="16"
                  value={selectedChannel}
                  onChange={(e) => { setSelectedChannel(Number(e.target.value)); setMidiError(''); setLearnedSource(''); }}
                  className="field-input measured"
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="midi-trigger" className="block text-xs font-medium text-muted">Message type</label>
                <div className="relative">
                  <select
                    id="midi-trigger"
                    data-testid="midi-trigger-select"
                    value={selectedTrigger}
                    onChange={(e) => { setSelectedTrigger(e.target.value as TriggerType); setMidiError(''); setLearnedSource(''); }}
                    className="field-input"
                  >
                    <option value={TriggerType.Note}>Note (key or pad)</option>
                    <option value={TriggerType.ControlChange}>Control Change (button, knob or fader)</option>
                    <option value={TriggerType.ProgramChange}>Program Change</option>
                  </select>
                  <span className="material-symbols-outlined absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none text-muted text-base" aria-hidden="true">
                    expand_more
                  </span>
                </div>
                {selectedTrigger === TriggerType.ControlChange && (
                  <p className="text-xs text-muted">Runs once each time the control rises to 64 or higher.</p>
                )}
              </div>
              <div className="space-y-1.5">
                <label htmlFor="midi-value" className="block text-xs font-medium text-muted">MIDI value (0 to 127)</label>
                <input
                  id="midi-value"
                  data-testid="midi-value-input"
                  type="number"
                  min="0"
                  max="127"
                  value={selectedMidiValue}
                  onChange={(e) => { setSelectedMidiValue(Number(e.target.value)); setMidiError(''); setLearnedSource(''); }}
                  className="field-input measured"
                />
                <input
                  data-testid="midi-value-slider"
                  type="range"
                  min="0"
                  max="127"
                  value={selectedMidiValue}
                  onChange={(e) => { setSelectedMidiValue(Number(e.target.value)); setMidiError(''); setLearnedSource(''); }}
                  className="w-full accent-accent mt-1 cursor-pointer"
                />
                <p className="text-xs text-muted">
                  Channel <span className="measured text-ink-2">{selectedChannel}</span>, {TRIGGER_LABELS[selectedTrigger]}{' '}
                  <span className="measured text-ink-2">{selectedMidiValue}</span>. Press a control with Learn or read its value in Live MIDI.
                </p>
              </div>
              {midiError && <p data-testid="midi-selector-error" role="alert" className="text-xs text-bad">{midiError}</p>}
              <div className="flex gap-2 justify-end pt-1">
                <button
                  data-testid="midi-selector-cancel"
                  type="button"
                  className="h-9 px-4 rounded-control border border-rule-2 bg-paper-2 text-ink-2 hover:text-ink hover:border-muted text-sm font-medium whitespace-nowrap transition-colors"
                  onClick={closeMidiSelector}
                >
                  Cancel
                </button>
                <button
                  data-testid="midi-selector-assign"
                  type="button"
                  className="h-9 px-4 rounded-control bg-accent text-accent-ink hover:opacity-90 active:opacity-80 text-sm font-medium whitespace-nowrap transition-opacity"
                  onClick={handleManualMapping}
                >
                  Assign
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
};

export default MappingGrid;
