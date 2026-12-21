/** Keep in sync with `string_to_key` in `src-tauri/src/actions.rs`. */
const NAMED_KEYS = new Set([
  'space', 'enter', 'tab', 'esc', 'backspace', 'delete', 'insert', 'home', 'end',
  'pageup', 'pagedown', 'up', 'down', 'left', 'right', 'capslock', 'numlock',
  'scrolllock', 'printscreen', 'pause',
  ...Array.from({ length: 12 }, (_, i) => `f${i + 1}`),
]);

const ALIASES: Record<string, string> = {
  escape: 'esc',
  return: 'enter',
  arrowup: 'up',
  arrowdown: 'down',
  arrowleft: 'left',
  arrowright: 'right',
};

/** Accepts typed text or a `KeyboardEvent.key`. Returns null if the backend cannot press it. */
export function parseKey(raw: string): string | null {
  if (raw === ' ') return 'space';
  const lower = raw.trim().toLowerCase();
  const key = ALIASES[lower] ?? lower;
  return key.length === 1 || NAMED_KEYS.has(key) ? key : null;
}
