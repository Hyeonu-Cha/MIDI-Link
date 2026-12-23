/**
 * End-to-end flows against the mocked backend: live MIDI events, saved payloads and
 * backend errors. Layout and DOM contracts are in layout.spec.ts.
 */

import { test, expect, Page } from '@playwright/test';
import { tauriMock } from './tauri-mock';

type TauriTest = {
  calls: [string, Record<string, unknown>][];
  fail: Record<string, string>;
  emit(event: string, payload: unknown): void;
};
type TestWindow = Window & { tauriTest: TauriTest };
type Midi = [type: string, data1: number, data2: number, channel?: number];

const byId = (page: Page, id: string) => page.getByTestId(id);
const card = (page: Page, name: string) =>
  byId(page, 'mapping-card').filter({ has: page.getByRole('heading', { name, exact: true }) });

/** Sends all events in one task, so they arrive as close together as possible. */
async function sendMidi(page: Page, ...events: Midi[]) {
  await page.evaluate((list) => {
    for (const [message_type, data1, data2, channel = 0] of list) {
      (window as unknown as TestWindow).tauriTest.emit('midi-event', {
        device_name: 'Mock MIDI Device', timestamp: 0, message_type, channel, data1, data2, velocity: data2,
      });
    }
  }, events);
}

async function openEditor(page: Page, trigger: string, value: number, actionType: string) {
  await byId(page, 'new-mapping-btn').click();
  await byId(page, 'midi-trigger-select').selectOption(trigger);
  await byId(page, 'midi-value-input').fill(String(value));
  await byId(page, 'midi-selector-assign').click();
  await byId(page, 'action-type-select').selectOption(actionType);
}

/** Saves the open editor and returns the mapping sent to the backend. */
async function save(page: Page, name: string) {
  await byId(page, 'mapping-name-input').fill(name);
  await byId(page, 'action-editor-save-btn').click();
  await expect(byId(page, 'action-editor-modal')).toHaveCount(0);
  return page.evaluate(() => {
    const calls = (window as unknown as TestWindow).tauriTest.calls;
    return calls.filter(([cmd]) => cmd === 'add_mapping_to_profile').pop()![1].mapping as { id: string; action: unknown };
  });
}

async function addUrlMapping(page: Page, trigger: string, value: number, name: string) {
  await openEditor(page, trigger, value, 'OpenUrl');
  await page.getByLabel('URL', { exact: true }).fill('https://example.com');
  return save(page, name);
}

let consoleErrors: string[];

test.beforeEach(async ({ page }) => {
  consoleErrors = [];
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => consoleErrors.push(e.message));
  await page.addInitScript(tauriMock);
  await page.goto('/');
  await byId(page, 'create-profile-btn').click();
  await byId(page, 'profile-name-input').fill('Live');
  await byId(page, 'profile-create-submit').click();
  await expect(byId(page, 'create-profile-modal')).toHaveCount(0);
});

test.afterEach(() => { expect(consoleErrors).toEqual([]); });

test.describe('Live MIDI', () => {
  test('monitor shows the event and the matching card lights briefly', async ({ page }) => {
    await addUrlMapping(page, 'Note', 60, 'Pad');
    await sendMidi(page, ['NoteOn', 60, 100]);
    await expect(card(page, 'Pad')).toHaveAttribute('data-active', 'true');
    await expect(byId(page, 'midi-event')).toContainText('C4');
    await expect(byId(page, 'midi-event')).toContainText('100');
    await expect(card(page, 'Pad')).toHaveAttribute('data-active', 'false');
  });

  test('every note of a chord lights its card', async ({ page }) => {
    await addUrlMapping(page, 'Note', 60, 'Low');
    await addUrlMapping(page, 'Note', 64, 'High');
    await sendMidi(page, ['NoteOn', 60, 99], ['NoteOn', 64, 99]);
    await expect(page.locator('[data-testid="mapping-card"][data-active="true"]')).toHaveCount(2);
  });

  test('a tap lights its card even when Note Off follows at once', async ({ page }) => {
    await addUrlMapping(page, 'Note', 60, 'Pad');
    // The first event starts the monitor throttle, so the tap falls inside it.
    await sendMidi(page, ['NoteOff', 1, 0], ['NoteOn', 60, 99], ['NoteOff', 60, 0]);
    await expect(card(page, 'Pad')).toHaveAttribute('data-active', 'true');
  });

  test('only the matching type, channel and CC range light a card', async ({ page }) => {
    await addUrlMapping(page, 'Note', 20, 'Note');
    await addUrlMapping(page, 'ControlChange', 20, 'Knob');
    await addUrlMapping(page, 'ProgramChange', 20, 'Program');
    await sendMidi(page, ['NoteOn', 20, 99, 3], ['ControlChange', 20, 63], ['ProgramChange', 20, 0]);
    await expect(card(page, 'Program')).toHaveAttribute('data-active', 'true');
    await expect(card(page, 'Note')).toHaveAttribute('data-active', 'false');
    await expect(card(page, 'Knob')).toHaveAttribute('data-active', 'false');
    await sendMidi(page, ['ControlChange', 20, 64]);
    await expect(card(page, 'Knob')).toHaveAttribute('data-active', 'true');
  });
});

test.describe('MIDI Learn', () => {
  test('captures an incoming MIDI control and opens the editor with it', async ({ page }) => {
    await byId(page, 'new-mapping-btn').click();
    const learnBtn = byId(page, 'midi-learn-btn');
    await learnBtn.click();
    await expect(learnBtn).toHaveAttribute('aria-pressed', 'true');

    // Non-triggering messages are ignored while listening
    await sendMidi(page, ['NoteOff', 40, 0], ['ControlChange', 12, 63]);
    await expect(learnBtn).toHaveAttribute('aria-pressed', 'true');

    await sendMidi(page, ['NoteOn', 64, 110, 2]);
    await expect(learnBtn).toHaveAttribute('aria-pressed', 'false');
    await expect(byId(page, 'midi-channel-input')).toHaveValue('3');
    await expect(byId(page, 'midi-trigger-select')).toHaveValue('Note');
    await expect(byId(page, 'midi-value-input')).toHaveValue('64');
    await expect(byId(page, 'midi-learn-status')).toContainText('CH 03 : Note 64');

    await byId(page, 'midi-selector-assign').click();
    await expect(byId(page, 'action-editor-modal')).toContainText('CH 03 : Note 64');
  });

  test('flags already-mapped sources and cancels Learn on Escape', async ({ page }) => {
    await addUrlMapping(page, 'Note', 60, 'Existing');
    await byId(page, 'new-mapping-btn').click();
    const learnBtn = byId(page, 'midi-learn-btn');

    await learnBtn.click();
    await page.keyboard.press('Escape');
    await expect(byId(page, 'midi-selector-modal')).toBeVisible();
    await expect(learnBtn).toHaveAttribute('aria-pressed', 'false');

    await learnBtn.click();
    await sendMidi(page, ['NoteOn', 60, 100, 0]);
    await expect(byId(page, 'midi-selector-error')).toContainText('already used by "Existing"');
  });

  test('rebinds an existing mapping via Change + Learn, vacates the old slot, and blocks conflicts', async ({ page }) => {
    await addUrlMapping(page, 'Note', 60, 'Pad A');
    await addUrlMapping(page, 'Note', 64, 'Pad B');

    await card(page, 'Pad A').click();
    await expect(byId(page, 'editor-source-badge')).toHaveText('CH 01 : Note 60');

    await byId(page, 'change-midi-source-btn').click();
    const learnBtn = byId(page, 'editor-midi-learn-btn');
    await expect(learnBtn).toHaveAttribute('aria-pressed', 'false');

    // Conflict with Pad B is flagged and blocks save
    await learnBtn.click();
    await expect(learnBtn).toHaveAttribute('aria-pressed', 'true');
    await sendMidi(page, ['NoteOn', 64, 100, 0]);
    await expect(byId(page, 'editor-midi-source-error')).toContainText('already used by "Pad B"');
    await byId(page, 'action-editor-save-btn').click();
    await expect(byId(page, 'action-editor-modal')).toBeVisible();

    // Learn an unused CC source and save
    await learnBtn.click();
    await sendMidi(page, ['ControlChange', 74, 127, 1]);
    await expect(byId(page, 'editor-source-badge')).toHaveText('CH 02 : CC 74');
    await byId(page, 'action-editor-save-btn').click();
    await expect(byId(page, 'action-editor-modal')).toHaveCount(0);

    // Old note 60 no longer lights Pad A; new CH 02 CC 74 does
    await expect(card(page, 'Pad A')).toContainText('CH 02 : CC 74');
    await sendMidi(page, ['NoteOn', 60, 100, 0]);
    await expect(card(page, 'Pad A')).toHaveAttribute('data-active', 'false');
    await sendMidi(page, ['ControlChange', 74, 127, 1]);
    await expect(card(page, 'Pad A')).toHaveAttribute('data-active', 'true');

    // Backend learn mode was toggled on and cleanly reset off
    const learnCalls = await page.evaluate(() =>
      (window as unknown as TestWindow).tauriTest.calls
        .filter(([cmd]) => cmd === 'set_midi_learn_mode')
        .map(([, args]) => args.enabled)
    );
    expect(learnCalls[0]).toBe(true);
    expect(learnCalls[learnCalls.length - 1]).toBe(false);
  });
});

test.describe('Saved actions', () => {
  const cases: { type: string; fill: (page: Page) => Promise<unknown>; action: unknown }[] = [
    {
      type: 'KeyboardShortcut',
      fill: async (page) => {
        await page.getByRole('button', { name: 'Ctrl' }).click();
        await page.getByTitle('Press a key to capture it').click();
        await page.keyboard.press('k');
      },
      action: { KeyboardShortcut: { keys: ['k'], modifiers: ['ctrl'] } },
    },
    {
      type: 'LaunchApplication',
      fill: async (page) => {
        await page.getByLabel('Browse for application').click();
        await page.getByLabel('Arguments (optional)').fill('--a "b c"');
      },
      action: { LaunchApplication: { path: '/mock/path/file.json', args: ['--a', 'b c'] } },
    },
    {
      type: 'OpenUrl',
      fill: (page) => page.getByLabel('URL', { exact: true }).fill('https://example.com'),
      action: { OpenUrl: { url: 'https://example.com' } },
    },
    {
      type: 'TypeText',
      fill: (page) => page.locator('textarea').fill('hi\nthere'),
      action: { TypeText: { text: 'hi\nthere' } },
    },
    {
      type: 'MouseClick',
      fill: async (page) => {
        await page.getByText('Pick Point on Screen').click();
        await expect(page.getByLabel('X', { exact: true })).toHaveValue('100');
      },
      action: { MouseClick: { button: 'left', x: 100, y: 200 } },
    },
    {
      type: 'SystemCommand',
      fill: (page) => page.getByLabel(/command/i).last().selectOption('Mute'),
      action: { SystemCommand: { command_type: 'Mute' } },
    },
    {
      type: 'ScriptExecution',
      fill: (page) => page.locator('textarea').fill('echo 1'),
      action: { ScriptExecution: { script_type: 'PowerShell', content: 'echo 1' } },
    },
  ];

  for (const { type, fill, action } of cases) {
    test(`${type} sends the right payload`, async ({ page }) => {
      await openEditor(page, 'Note', 60, type);
      await fill(page);
      expect((await save(page, type)).action).toEqual(action);
    });
  }

  test('a macro accepts any whole-number delay and survives an edit', async ({ page }) => {
    await openEditor(page, 'Note', 60, 'OpenUrl');
    await page.getByLabel('URL', { exact: true }).fill('https://example.com');
    await byId(page, 'multi-action-toggle').setChecked(true, { force: true });
    await byId(page, 'add-step-select').selectOption('TypeText');
    await page.getByPlaceholder('Text to type').fill('yo');
    await byId(page, 'step-fields').getByRole('spinbutton').fill('250');
    const created = await save(page, 'Macro');
    expect(created.action).toEqual({
      MultiStepMacro: {
        steps: [
          { action: { OpenUrl: { url: 'https://example.com' } }, delay_ms: 0 },
          { action: { TypeText: { text: 'yo' } }, delay_ms: 250 },
        ],
      },
    });

    await card(page, 'Macro').click();
    const edited = await save(page, 'Renamed');
    expect(edited).toMatchObject({ id: created.id, action: created.action });
  });
});

test.describe('Backend errors', () => {
  test('a failed action shows a toast', async ({ page }) => {
    await page.evaluate(() => (window as unknown as TestWindow).tauriTest.emit('action-error', 'Could not open app'));
    await expect(byId(page, 'toast')).toContainText('Could not open app');
  });

  test('a failed save keeps the editor open with its input', async ({ page }) => {
    await page.evaluate(() => { (window as unknown as TestWindow).tauriTest.fail.add_mapping_to_profile = 'disk full'; });
    await openEditor(page, 'Note', 60, 'OpenUrl');
    await page.getByLabel('URL', { exact: true }).fill('https://example.com');
    await byId(page, 'mapping-name-input').fill('Kept');
    await byId(page, 'action-editor-save-btn').click();
    await expect(byId(page, 'general-error')).toBeVisible();
    await expect(byId(page, 'mapping-name-input')).toHaveValue('Kept');
  });
});
