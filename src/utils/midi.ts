import { TriggerType } from '../types';

export const TRIGGER_LABELS: Record<TriggerType, string> = {
  [TriggerType.Note]: 'Note',
  [TriggerType.ControlChange]: 'CC',
  [TriggerType.ProgramChange]: 'PC',
};

/** What a mapping listens to. */
export interface MidiSource {
  channel: number;
  trigger: TriggerType;
  number: number;
}

/** Same format as `mapping_key` in `src-tauri/src/midi.rs`. */
export function mappingKey({ channel, trigger, number }: MidiSource): string {
  return `${channel}:${TRIGGER_LABELS[trigger].toLowerCase()}:${number}`;
}

export function sourceLabel({ channel, trigger, number }: MidiSource): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `CH ${pad(channel + 1)} : ${TRIGGER_LABELS[trigger]} ${pad(number)}`;
}
