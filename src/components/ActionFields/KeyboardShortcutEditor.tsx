import React, { useId, useRef, useState } from 'react';
import { parseKey } from '../../utils/keys';

interface KeyboardShortcutEditorProps {
  keys: string[];
  modifiers: string[];
  errors: Record<string, string>;
  onKeysChange: (keys: string[]) => void;
  onModifiersChange: (modifiers: string[]) => void;
  onErrorClear: (field: string) => void;
}

const MODIFIER_KEYS = new Set(['control', 'ctrl', 'alt', 'shift', 'meta', 'os', 'super']);
const MODIFIER_LABELS: Record<string, string> = {
  ctrl: 'Ctrl',
  alt: 'Alt',
  shift: 'Shift',
  meta: 'Meta',
};
const MAX_KEY_LENGTH = 16;

const KeyboardShortcutEditor: React.FC<KeyboardShortcutEditorProps> = ({
  keys,
  modifiers,
  errors,
  onKeysChange,
  onModifiersChange,
  onErrorClear,
}) => {
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [keyInput, setKeyInput] = useState('');
  const [keyError, setKeyError] = useState('');
  const [captureMode, setCaptureMode] = useState(false);

  const handleModifierToggle = (modifier: string) => {
    const newModifiers = modifiers.includes(modifier)
      ? modifiers.filter(m => m !== modifier)
      : [...modifiers, modifier];
    onModifiersChange(newModifiers);
    if (errors.keys) onErrorClear('keys');
  };

  const addKey = (raw: string) => {
    if (!raw) return;
    const key = parseKey(raw);
    if (!key) {
      setKeyError(`"${raw}" is not a supported key`);
      return;
    }
    if (!keys.includes(key)) onKeysChange([...keys, key]);
    setKeyInput('');
    setKeyError('');
    if (errors.keys) onErrorClear('keys');
  };

  const handleAddKey = () => addKey(keyInput);

  const handleRemoveKey = (key: string) => {
    onKeysChange(keys.filter(k => k !== key));
  };

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (captureMode) {
      if (MODIFIER_KEYS.has(e.key.toLowerCase())) return;
      e.preventDefault();
      e.stopPropagation();
      e.nativeEvent.stopImmediatePropagation();
      addKey(e.key);
      setCaptureMode(false);
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      handleAddKey();
    }
  };

  return (
    <div className="space-y-4">
      {/* Modifiers */}
      <div className="space-y-1.5">
        <span className="block text-xs font-medium text-muted">Modifiers</span>
        <div data-testid="modifier-checkboxes" className="flex flex-wrap gap-2">
          {['ctrl', 'alt', 'shift', 'meta'].map(modifier => {
            const active = modifiers.includes(modifier);
            return (
              <button
                key={modifier}
                type="button"
                aria-pressed={active}
                onClick={() => handleModifierToggle(modifier)}
                className={`h-8 px-3 rounded-control border text-xs font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-cool-soft border-cool text-cool'
                    : 'bg-paper-3 border-rule-2 text-ink-2 hover:border-muted hover:text-ink'
                }`}
              >
                {MODIFIER_LABELS[modifier]}
              </button>
            );
          })}
        </div>
      </div>

      {/* Keys */}
      <div className="space-y-1.5">
        <label htmlFor={inputId} className="block text-xs font-medium text-muted">Keys</label>
        <div className="flex gap-2">
          <input
            id={inputId}
            ref={inputRef}
            type="text"
            value={keyInput}
            maxLength={MAX_KEY_LENGTH}
            onChange={(e) => { setKeyInput(e.target.value); setKeyError(''); }}
            onBlur={() => setCaptureMode(false)}
            placeholder={captureMode ? 'Press any key…' : 'e.g. a, space, enter'}
            onKeyDown={handleInputKeyDown}
            className="field-input measured flex-1 min-w-0"
          />
          <button
            type="button"
            // Keep focus in the input: blurring it ends capture mode, so this click would re-enable it
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => { setCaptureMode(!captureMode); inputRef.current?.focus(); }}
            aria-pressed={captureMode}
            title="Press a key to capture it"
            className={`h-9 px-3 rounded-control border text-xs font-medium transition-colors flex-shrink-0 whitespace-nowrap ${
              captureMode
                ? 'bg-cool-soft border-cool text-cool'
                : 'bg-paper-3 border-rule-2 text-ink-2 hover:border-muted hover:text-ink'
            }`}
          >
            {captureMode ? 'Listening' : 'Capture'}
          </button>
          <button
            type="button"
            onClick={handleAddKey}
            className="h-9 px-4 rounded-control bg-paper-3 border border-rule-2 text-ink hover:border-muted text-xs font-medium transition-colors flex-shrink-0 whitespace-nowrap"
          >
            Add
          </button>
        </div>
        {keys.length > 0 && (
          <div className="flex flex-wrap gap-1.5 pt-1">
            {keys.map(key => (
              <span
                key={key}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-chip bg-paper-3 border border-rule measured text-xs text-ink"
              >
                {key}
                <button
                  type="button"
                  aria-label={`Remove key ${key}`}
                  onClick={() => handleRemoveKey(key)}
                  className="text-muted hover:text-bad transition-colors leading-none"
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        )}
        {keyError && <p role="alert" className="text-xs text-bad">{keyError}</p>}
        {errors.keys && <p role="alert" className="text-xs text-bad">{errors.keys}</p>}
      </div>
    </div>
  );
};

export default KeyboardShortcutEditor;
