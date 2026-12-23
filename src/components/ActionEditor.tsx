import { FC, useEffect, useRef, useState } from 'react';
import { Profile, Action, ActionMapping, MidiEvent, SystemCommandType, TriggerType, MacroStep } from '../types';
import { midiApi, profileApi } from '../services/api';
import { useActionForm } from '../hooks/useActionForm';
import { useModalFocus } from '../hooks/useModalFocus';
import { ActionValidator } from '../utils/ActionValidator';
import { splitArgs } from '../utils/args';
import { MidiSource, eventToMidiSource, mappingKey, sourceLabel } from '../utils/midi';
import KeyboardShortcutEditor from './ActionFields/KeyboardShortcutEditor';
import ActionFieldsRenderer from './ActionFields/ActionFieldsRenderer';

function generateMappingId(profileId: string, source: MidiSource): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${profileId}_${mappingKey(source)}_${Date.now()}`;
}

/** Extract the type key and payload from a discriminated union Action. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function getActionData(action: Action): { type: string; data: Record<string, any> } {
  const type = Object.keys(action)[0];
  const data = Object.values(action)[0];
  return { type, data };
}

function getStepIcon(actionType: string): string {
  switch (actionType) {
    case 'KeyboardShortcut': return 'keyboard';
    case 'LaunchApplication': return 'launch';
    case 'OpenUrl': return 'open_in_browser';
    case 'TypeText': return 'keyboard_alt';
    case 'MouseClick': return 'mouse';
    case 'SystemCommand': return 'bolt';
    case 'ScriptExecution': return 'terminal';
    default: return 'settings';
  }
}

interface ActionEditorProps {
  source: MidiSource;
  profile: Profile | null;
  editingMapping?: ActionMapping | null;
  midiEnabled?: boolean;
  subscribeMidi?: (listener: (event: MidiEvent) => void) => () => void;
  onClose: () => void;
  onSave: () => void;
}

const ActionEditor: FC<ActionEditorProps> = ({
  source,
  profile,
  editingMapping,
  midiEnabled = false,
  subscribeMidi,
  onClose,
  onSave,
}) => {
  const { formState, updateField, setErrors, clearError } = useActionForm(editingMapping);
  const dialogRef = useRef<HTMLDivElement>(null);
  const [selectedChannel, setSelectedChannel] = useState(source.channel + 1);
  const [selectedTrigger, setSelectedTrigger] = useState<TriggerType>(source.trigger);
  const [selectedMidiValue, setSelectedMidiValue] = useState(source.number);
  const [editingSource, setEditingSource] = useState(false);
  const [isLearning, setIsLearning] = useState(false);
  const [learnedSource, setLearnedSource] = useState('');
  const [sourceError, setSourceError] = useState('');

  useModalFocus(true, dialogRef);

  useEffect(() => {
    setSelectedChannel(source.channel + 1);
    setSelectedTrigger(source.trigger);
    setSelectedMidiValue(source.number);
    setEditingSource(false);
    setIsLearning(false);
    setLearnedSource('');
    setSourceError('');
  }, [source.channel, source.trigger, source.number]);

  useEffect(() => {
    if (!editingSource || !isLearning || !subscribeMidi) return;
    midiApi.setMidiLearnMode(true).catch(console.error);
    const unsubscribe = subscribeMidi((event) => {
      const captured = eventToMidiSource(event);
      if (!captured) return;
      setSelectedChannel(captured.channel + 1);
      setSelectedTrigger(captured.trigger);
      setSelectedMidiValue(captured.number);
      setIsLearning(false);
      const existing = profile?.mappings[mappingKey(captured)];
      if (existing && existing.id !== editingMapping?.id) {
        setLearnedSource('');
        setSourceError(`${sourceLabel(captured)} is already used by "${existing.name}".`);
      } else {
        setSourceError('');
        setLearnedSource(sourceLabel(captured));
      }
    });
    return () => {
      unsubscribe();
      midiApi.setMidiLearnMode(false).catch(console.error);
    };
  }, [editingSource, isLearning, subscribeMidi, profile, editingMapping]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (e.key === 'Escape') {
        if (isLearning) {
          setIsLearning(false);
        } else {
          onClose();
        }
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose, isLearning]);

  const inRange = (n: number, min: number, max: number) => Number.isInteger(n) && n >= min && n <= max;
  const displaySource: MidiSource =
    inRange(selectedChannel, 1, 16) && inRange(selectedMidiValue, 0, 127)
      ? { channel: selectedChannel - 1, trigger: selectedTrigger, number: selectedMidiValue }
      : source;

  const buildAction = (): Action => {
    const { actionType, keys, modifiers, appPath, appArgs, url, text,
      mouseButton, mouseX, mouseY, systemCommand, scriptType, scriptContent,
      isMultiAction, macroSteps } = formState;

    let primaryAction: Action;
    switch (actionType) {
      case 'KeyboardShortcut': primaryAction = { KeyboardShortcut: { keys, modifiers } }; break;
      case 'LaunchApplication': primaryAction = { LaunchApplication: { path: appPath, args: splitArgs(appArgs) } }; break;
      case 'OpenUrl': primaryAction = { OpenUrl: { url } }; break;
      case 'TypeText': primaryAction = { TypeText: { text } }; break;
      case 'MouseClick': primaryAction = { MouseClick: { button: mouseButton, x: mouseX, y: mouseY } }; break;
      case 'SystemCommand': primaryAction = { SystemCommand: { command_type: systemCommand } }; break;
      case 'ScriptExecution': primaryAction = { ScriptExecution: { script_type: scriptType, content: scriptContent } }; break;
      default: primaryAction = { KeyboardShortcut: { keys: [], modifiers: [] } };
    }
    if (isMultiAction && macroSteps.length > 0) {
      return { MultiStepMacro: { steps: [{ action: primaryAction, delay_ms: 0 }, ...macroSteps] } };
    }
    return primaryAction;
  };

  const handleSave = async () => {
    if (!profile) return;

    let nextSourceError = '';
    if (!inRange(selectedChannel, 1, 16)) {
      nextSourceError = 'Channel must be between 1 and 16.';
    } else if (!inRange(selectedMidiValue, 0, 127)) {
      nextSourceError = 'Value must be between 0 and 127.';
    } else {
      const candidate: MidiSource = {
        channel: selectedChannel - 1,
        trigger: selectedTrigger,
        number: selectedMidiValue,
      };
      const existing = profile.mappings[mappingKey(candidate)];
      if (existing && existing.id !== editingMapping?.id) {
        nextSourceError = `${sourceLabel(candidate)} is already used by "${existing.name}".`;
      }
    }
    setSourceError(nextSourceError);
    if (nextSourceError) {
      setEditingSource(true);
    }

    const validator = new ActionValidator();
    const validationErrors = validator.validate(formState.actionType, formState, formState.isMultiAction, formState.macroSteps);
    setErrors(validationErrors);
    if (nextSourceError || validator.hasErrors()) return;

    const targetSource: MidiSource = {
      channel: selectedChannel - 1,
      trigger: selectedTrigger,
      number: selectedMidiValue,
    };

    const mapping: ActionMapping = {
      id: editingMapping ? editingMapping.id : generateMappingId(profile.id, targetSource),
      name: formState.mappingName,
      midi_channel: targetSource.channel,
      midi_note_or_cc: targetSource.number,
      trigger_type: targetSource.trigger,
      action: buildAction(),
    };

    try {
      await profileApi.addMappingToProfile(mapping);
      onSave();
    } catch {
      setErrors({ general: 'Failed to save mapping. Please try again.' });
    }
  };

  const updateStep = (index: number, updated: MacroStep) => {
    const newSteps = [...formState.macroSteps];
    newSteps[index] = updated;
    updateField('macroSteps', newSteps);
  };

  const removeStep = (index: number) => {
    updateField('macroSteps', formState.macroSteps.filter((_, i) => i !== index));
    setErrors({}); // step errors are keyed by index
  };

  const addStep = (actionType: string) => {
    let newAction: Action;
    switch (actionType) {
      case 'OpenUrl':           newAction = { OpenUrl: { url: '' } }; break;
      case 'LaunchApplication': newAction = { LaunchApplication: { path: '', args: [] } }; break;
      case 'KeyboardShortcut':  newAction = { KeyboardShortcut: { keys: [], modifiers: [] } }; break;
      case 'TypeText':          newAction = { TypeText: { text: '' } }; break;
      case 'SystemCommand':     newAction = { SystemCommand: { command_type: SystemCommandType.VolumeUp } }; break;
      default:                  newAction = { OpenUrl: { url: '' } };
    }
    updateField('macroSteps', [...formState.macroSteps, { action: newAction, delay_ms: 500 }]);
  };

  return (
    <div
      data-testid="action-editor-modal"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-scrim"
    >
      <div
        ref={dialogRef}
        data-testid="action-editor-modal-content"
        role="dialog"
        aria-modal="true"
        aria-labelledby="action-editor-heading"
        tabIndex={-1}
        className="w-full max-w-2xl bg-paper-2 rounded-panel border border-rule-2 overflow-hidden flex flex-col max-h-[min(740px,92dvh)]"
      >

        {/* Modal Header */}
        <div
          data-testid="action-editor-modal-header"
          className="px-6 py-4 border-b border-rule flex justify-between items-center gap-4 flex-shrink-0"
        >
          <div className="flex flex-wrap items-center gap-3 min-w-0">
            <h2 id="action-editor-heading" className="text-lg font-medium text-ink tracking-tight">
              {editingMapping ? 'Edit mapping' : 'New mapping'}
            </h2>
            <span data-testid="editor-source-badge" className="measured text-xs text-cool bg-cool-soft border border-rule px-2 py-0.5 rounded-chip whitespace-nowrap">
              {sourceLabel(displaySource)}
            </span>
            <button
              data-testid="change-midi-source-btn"
              type="button"
              aria-expanded={editingSource}
              onClick={() => {
                if (editingSource) {
                  setIsLearning(false);
                  setEditingSource(false);
                } else {
                  setEditingSource(true);
                  setLearnedSource('');
                }
              }}
              className="h-6 px-2 rounded-control border border-rule-2 bg-paper-3 text-xs font-medium text-ink-2 hover:text-ink hover:border-muted transition-colors whitespace-nowrap"
            >
              {editingSource ? 'Done' : 'Change'}
            </button>
          </div>
          <button
            data-testid="action-editor-close-btn"
            type="button"
            aria-label="Close editor"
            className="h-8 w-8 inline-flex items-center justify-center rounded-control text-muted hover:text-ink transition-colors flex-shrink-0"
            onClick={onClose}
          >
            <span className="material-symbols-outlined text-lg" aria-hidden="true">close</span>
          </button>
        </div>

        {/* Modal Form */}
        <form onSubmit={(e) => { e.preventDefault(); handleSave(); }} className="flex flex-col min-h-0 flex-1">
          <div
            data-testid="action-editor-modal-body"
            className="p-6 space-y-6 overflow-y-auto flex-1 min-h-0"
          >
            {/* Inline MIDI Source editor */}
            {editingSource && (
              <div data-testid="editor-midi-source-panel" className="p-4 rounded-panel bg-paper-3 border border-rule space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-medium text-muted">MIDI source</span>
                  <button
                    data-testid="editor-midi-learn-btn"
                    type="button"
                    disabled={!midiEnabled || !subscribeMidi}
                    aria-pressed={isLearning}
                    title={midiEnabled ? 'Press a MIDI key, pad, button or knob to fill in these fields' : 'Connect a MIDI device to use Learn mode'}
                    onClick={() => {
                      setSourceError('');
                      setLearnedSource('');
                      setIsLearning((prev) => !prev);
                    }}
                    className={`h-8 px-3 inline-flex items-center gap-1.5 rounded-control border text-xs font-medium transition-colors whitespace-nowrap disabled:opacity-55 disabled:cursor-not-allowed ${
                      isLearning
                        ? 'bg-cool-soft border-cool text-cool'
                        : 'bg-paper-2 border-rule-2 text-ink-2 hover:text-ink hover:border-muted'
                    }`}
                  >
                    <span className="material-symbols-outlined text-sm" aria-hidden="true">
                      {isLearning ? 'sensors' : 'piano'}
                    </span>
                    <span>{isLearning ? 'Listening — press a MIDI control…' : 'Learn from MIDI'}</span>
                  </button>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="space-y-1">
                    <label htmlFor="editor-midi-channel" className="block text-xs text-muted">Channel (1–16)</label>
                    <input
                      id="editor-midi-channel"
                      data-testid="editor-midi-channel-input"
                      type="number"
                      min="1"
                      max="16"
                      value={selectedChannel}
                      onChange={(e) => { setSelectedChannel(Number(e.target.value)); setSourceError(''); setLearnedSource(''); }}
                      className="field-input measured h-8 min-h-0 text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <label htmlFor="editor-midi-trigger" className="block text-xs text-muted">Message type</label>
                    <div className="relative">
                      <select
                        id="editor-midi-trigger"
                        data-testid="editor-midi-trigger-select"
                        value={selectedTrigger}
                        onChange={(e) => { setSelectedTrigger(e.target.value as TriggerType); setSourceError(''); setLearnedSource(''); }}
                        className="field-input h-8 min-h-0 text-xs pr-7"
                      >
                        <option value={TriggerType.Note}>Note</option>
                        <option value={TriggerType.ControlChange}>Control Change</option>
                        <option value={TriggerType.ProgramChange}>Program Change</option>
                      </select>
                      <span className="material-symbols-outlined absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none text-muted text-sm" aria-hidden="true">
                        expand_more
                      </span>
                    </div>
                  </div>
                  <div className="space-y-1">
                    <label htmlFor="editor-midi-value" className="block text-xs text-muted">Value (0–127)</label>
                    <input
                      id="editor-midi-value"
                      data-testid="editor-midi-value-input"
                      type="number"
                      min="0"
                      max="127"
                      value={selectedMidiValue}
                      onChange={(e) => { setSelectedMidiValue(Number(e.target.value)); setSourceError(''); setLearnedSource(''); }}
                      className="field-input measured h-8 min-h-0 text-xs"
                    />
                  </div>
                </div>
                {learnedSource && (
                  <p data-testid="editor-midi-learn-status" role="status" className="text-xs text-cool">
                    Captured <span className="measured">{learnedSource}</span>.
                  </p>
                )}
                {sourceError && (
                  <p data-testid="editor-midi-source-error" role="alert" className="text-xs text-bad">
                    {sourceError}
                  </p>
                )}
              </div>
            )}

            {/* Name + Type row */}
            <div data-testid="form-row" className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div data-testid="form-group-name" className="space-y-1.5">
                <label htmlFor="mapping-name" className="block text-xs font-medium text-muted">Mapping name</label>
                <input
                  id="mapping-name"
                  data-testid="mapping-name-input"
                  data-error={formState.errors.mappingName ? 'true' : 'false'}
                  aria-invalid={formState.errors.mappingName ? 'true' : 'false'}
                  type="text"
                  value={formState.mappingName}
                  onChange={(e) => { updateField('mappingName', e.target.value); clearError('mappingName'); }}
                  placeholder="Enter mapping name"
                  className="field-input"
                />
                {formState.errors.mappingName && (
                  <p data-testid="mapping-name-error" role="alert" className="text-xs text-bad">
                    {formState.errors.mappingName}
                  </p>
                )}
              </div>
              <div data-testid="form-group-type" className="space-y-1.5">
                <label htmlFor="action-type" className="block text-xs font-medium text-muted">Action type</label>
                <div className="relative">
                  <select
                    id="action-type"
                    data-testid="action-type-select"
                    value={formState.actionType}
                    onChange={(e) => updateField('actionType', e.target.value)}
                    className="field-input"
                  >
                    <option value="KeyboardShortcut">Keyboard Shortcut</option>
                    <option value="LaunchApplication">Launch Application</option>
                    <option value="OpenUrl">Open URL</option>
                    <option value="TypeText">Type Text</option>
                    <option value="MouseClick">Mouse Click</option>
                    <option value="SystemCommand">System Command</option>
                    <option value="ScriptExecution">Script Execution</option>
                  </select>
                  <span className="material-symbols-outlined absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none text-muted text-base" aria-hidden="true">
                    expand_more
                  </span>
                </div>
              </div>
            </div>

            {/* Multi-action toggle */}
            <div className="flex items-center gap-3 py-3 border-y border-rule">
              <label className="relative inline-flex items-center cursor-pointer flex-shrink-0">
                <input
                  data-testid="multi-action-toggle"
                  type="checkbox"
                  checked={formState.isMultiAction}
                  onChange={(e) => { updateField('isMultiAction', e.target.checked); if (!e.target.checked) updateField('macroSteps', []); }}
                  className="sr-only peer"
                />
                <div className="w-9 h-5 bg-rule peer-checked:bg-accent rounded-full transition-colors peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-focus peer-focus-visible:outline-offset-2 after:content-[''] after:absolute after:top-0.5 after:left-0.5 after:bg-ink after:rounded-full after:h-4 after:w-4 after:transition-transform peer-checked:after:translate-x-4 peer-checked:after:bg-accent-ink" />
              </label>
              <span className="text-sm text-ink-2">Enable macro sequence</span>
            </div>

            {/* Primary action fields */}
            <div className="space-y-3">
              <h3 className="text-xs font-medium text-muted">
                {formState.isMultiAction ? 'Primary action' : 'Action configuration'}
              </h3>
              <ActionFieldsRenderer
                actionType={formState.actionType}
                formData={formState}
                errors={formState.errors}
                onUpdateField={(field, value) => updateField(field as keyof typeof formState, value)}
                onErrorClear={clearError}
              />
            </div>

            {/* Macro steps */}
            {formState.isMultiAction && (
              <div className="space-y-4 pt-2 border-t border-rule">
                <div className="flex flex-wrap justify-between items-center gap-3">
                  <h3 className="text-xs font-medium text-muted">Additional steps</h3>
                  <div className="relative w-44">
                    <select
                      data-testid="add-step-select"
                      aria-label="Add macro step"
                      value=""
                      onChange={(e) => { if (e.target.value) { addStep(e.target.value); (e.target as HTMLSelectElement).value = ''; } }}
                      className="field-input h-8 min-h-0 text-xs"
                    >
                      <option value="">Add step…</option>
                      <option value="OpenUrl">Open URL</option>
                      <option value="LaunchApplication">Launch App</option>
                      <option value="KeyboardShortcut">Keyboard</option>
                      <option value="TypeText">Type Text</option>
                      <option value="SystemCommand">System Command</option>
                    </select>
                    <span className="material-symbols-outlined absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none text-muted text-sm" aria-hidden="true">
                      expand_more
                    </span>
                  </div>
                </div>

                <div className="relative pl-6 space-y-3">
                  {formState.macroSteps.length > 0 && (
                    <div className="absolute left-[7px] top-3 bottom-3 w-px bg-rule-2" aria-hidden="true" />
                  )}

                  {formState.macroSteps.map((step, index) => {
                    const { type: stepActionType, data: actionData } = getActionData(step.action);
                    const errPrefix = `step${index}`;

                    return (
                      <div data-testid="macro-step" key={index} className="relative group">
                        <div className="absolute -left-[21px] top-5 w-2.5 h-2.5 rounded-full bg-paper-3 border border-rule-2" aria-hidden="true" />

                        <div className="flex flex-col gap-3 p-4 rounded-panel bg-paper-3 border border-rule">
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-3 min-w-0">
                              <span className="measured text-xs text-muted w-5 flex-shrink-0">
                                {String(index + 1).padStart(2, '0')}
                              </span>
                              <span className="material-symbols-outlined text-base text-cool" aria-hidden="true">
                                {getStepIcon(stepActionType)}
                              </span>
                              <div data-testid="step-action-selector" className="relative">
                                <select
                                  data-testid="step-action-type-select"
                                  aria-label={`Step ${index + 1} action type`}
                                  value={stepActionType}
                                  onChange={(e) => {
                                    let newAction: Action;
                                    switch (e.target.value) {
                                      case 'KeyboardShortcut':  newAction = { KeyboardShortcut: { keys: [], modifiers: [] } }; break;
                                      case 'OpenUrl':           newAction = { OpenUrl: { url: '' } }; break;
                                      case 'TypeText':          newAction = { TypeText: { text: '' } }; break;
                                      case 'LaunchApplication': newAction = { LaunchApplication: { path: '', args: [] } }; break;
                                      case 'SystemCommand':     newAction = { SystemCommand: { command_type: SystemCommandType.VolumeUp } }; break;
                                      default:                  newAction = { OpenUrl: { url: '' } };
                                    }
                                    updateStep(index, { ...step, action: newAction });
                                    setErrors({});
                                  }}
                                  className="field-input h-8 min-h-0 text-xs font-medium pr-7"
                                >
                                  <option value="KeyboardShortcut">Keyboard Shortcut</option>
                                  <option value="OpenUrl">Open URL</option>
                                  <option value="TypeText">Type Text</option>
                                  <option value="LaunchApplication">Launch Application</option>
                                  <option value="SystemCommand">System Command</option>
                                </select>
                                <span className="material-symbols-outlined absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none text-muted text-sm" aria-hidden="true">
                                  expand_more
                                </span>
                              </div>
                            </div>
                            <button
                              data-testid="macro-step-remove"
                              type="button"
                              aria-label={`Remove step ${index + 1}`}
                              onClick={() => removeStep(index)}
                              className="h-7 w-7 inline-flex items-center justify-center rounded-control text-muted hover:text-bad hover:bg-bad-soft transition-colors opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
                            >
                              <span className="material-symbols-outlined text-base" aria-hidden="true">delete</span>
                            </button>
                          </div>

                          {/* Step-specific fields */}
                          <div data-testid="step-fields" className="pl-8 space-y-3">
                            {stepActionType === 'OpenUrl' && (
                              <input
                                type="url"
                                value={actionData.url}
                                placeholder="https://example.com"
                                onChange={(e) => { updateStep(index, { ...step, action: { OpenUrl: { url: e.target.value } } }); clearError(`${errPrefix}_url`); }}
                                className="field-input measured"
                              />
                            )}
                            {stepActionType === 'TypeText' && (
                              <input
                                type="text"
                                value={actionData.text}
                                placeholder="Text to type"
                                onChange={(e) => { updateStep(index, { ...step, action: { TypeText: { text: e.target.value } } }); clearError(`${errPrefix}_text`); }}
                                className="field-input"
                              />
                            )}
                            {stepActionType === 'LaunchApplication' && (
                              <input
                                type="text"
                                value={actionData.path}
                                placeholder="C:\Program Files\app.exe"
                                onChange={(e) => { updateStep(index, { ...step, action: { LaunchApplication: { path: e.target.value, args: actionData.args } } }); clearError(`${errPrefix}_path`); }}
                                className="field-input measured"
                              />
                            )}
                            {stepActionType === 'SystemCommand' && (
                              <div className="relative">
                                <select
                                  value={actionData.command_type}
                                  onChange={(e) => {
                                    updateStep(index, { ...step, action: { SystemCommand: { command_type: e.target.value as SystemCommandType } } });
                                    clearError(`${errPrefix}_systemCommand`);
                                  }}
                                  className="field-input"
                                >
                                  {actionData.command_type === SystemCommandType.Unsupported && (
                                    <option value={SystemCommandType.Unsupported} disabled>Unsupported command</option>
                                  )}
                                  <optgroup label="Media"><option value={SystemCommandType.VolumeUp}>Volume Up</option><option value={SystemCommandType.VolumeDown}>Volume Down</option><option value={SystemCommandType.Mute}>Mute</option><option value={SystemCommandType.PlayPause}>Play/Pause</option><option value={SystemCommandType.NextTrack}>Next Track</option><option value={SystemCommandType.PreviousTrack}>Prev Track</option></optgroup>
                                  <optgroup label="System"><option value={SystemCommandType.Sleep}>Sleep</option><option value={SystemCommandType.Lock}>Lock Screen</option></optgroup>
                                  <optgroup label="Window"><option value={SystemCommandType.MinimizeWindow}>Minimize</option><option value={SystemCommandType.MaximizeWindow}>Maximize</option><option value={SystemCommandType.CloseWindow}>Close Window</option></optgroup>
                                  <optgroup label="Utilities"><option value={SystemCommandType.Screenshot}>Screenshot</option><option value={SystemCommandType.ClipboardCopy}>Copy</option><option value={SystemCommandType.ClipboardPaste}>Paste</option></optgroup>
                                </select>
                                <span className="material-symbols-outlined absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none text-muted text-base" aria-hidden="true">
                                  expand_more
                                </span>
                              </div>
                            )}
                            {stepActionType === 'KeyboardShortcut' && (
                              <KeyboardShortcutEditor
                                keys={actionData.keys}
                                modifiers={actionData.modifiers}
                                errors={{}}
                                onKeysChange={(keys) => { updateStep(index, { ...step, action: { KeyboardShortcut: { keys, modifiers: actionData.modifiers } } }); clearError(`${errPrefix}_keys`); }}
                                onModifiersChange={(modifiers) => { updateStep(index, { ...step, action: { KeyboardShortcut: { keys: actionData.keys, modifiers } } }); clearError(`${errPrefix}_keys`); }}
                                onErrorClear={clearError}
                              />
                            )}
                            <div className="flex items-center gap-2">
                              <label className="text-xs text-muted">Delay</label>
                              <input
                                type="number"
                                value={step.delay_ms}
                                min="0"
                                step="1"
                                onChange={(e) => updateStep(index, { ...step, delay_ms: Number(e.target.value) })}
                                className="field-input measured w-24 h-8 min-h-0 text-right text-xs"
                              />
                              <span className="measured text-xs text-muted">ms</span>
                            </div>
                            {Object.entries(formState.errors)
                              .filter(([field]) => field.startsWith(`${errPrefix}_`))
                              .map(([field, message]) => <p key={field} role="alert" className="text-xs text-bad">{message}</p>)}
                          </div>
                        </div>
                      </div>
                    );
                  })}

                  {formState.macroSteps.length === 0 && (
                    <p className="text-xs text-muted">No additional steps yet. Choose an action from Add step above.</p>
                  )}
                </div>
                {formState.errors.macroSteps && <p role="alert" className="text-xs text-bad">{formState.errors.macroSteps}</p>}
              </div>
            )}

            {formState.errors.general && (
              <div data-testid="general-error" role="alert" className="p-3 rounded-control bg-bad-soft border border-bad text-sm text-bad">
                {formState.errors.general}
              </div>
            )}
          </div>

          {/* Modal Footer */}
          <div
            data-testid="action-editor-modal-footer"
            className="px-6 py-4 bg-paper-3 border-t border-rule flex items-center justify-between gap-4 flex-shrink-0"
          >
            {editingMapping ? (
              <button
                type="button"
                className="inline-flex items-center gap-1.5 h-9 px-3 rounded-control text-xs font-medium text-bad hover:bg-bad-soft whitespace-nowrap transition-colors"
                onClick={async () => {
                  try {
                    await profileApi.deleteMapping(editingMapping.id);
                    onSave();
                  } catch {
                    setErrors({ general: 'Failed to delete mapping.' });
                  }
                }}
              >
                <span className="material-symbols-outlined text-base" aria-hidden="true">delete</span>
                <span>Delete mapping</span>
              </button>
            ) : <div />}
            <div className="flex gap-2 items-center">
              <button
                data-testid="action-editor-cancel-btn"
                type="button"
                onClick={onClose}
                className="h-9 px-4 rounded-control border border-rule-2 bg-paper-2 text-ink-2 hover:text-ink hover:border-muted text-sm font-medium whitespace-nowrap transition-colors"
              >
                Cancel
              </button>
              <button
                data-testid="action-editor-save-btn"
                type="submit"
                className="h-9 px-5 rounded-control bg-accent text-accent-ink hover:opacity-90 active:opacity-80 text-sm font-medium whitespace-nowrap transition-opacity"
              >
                Save
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};

export default ActionEditor;
