import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { MidiMessageType } from '../types';
import Dashboard from '../components/Dashboard';

vi.mocked(invoke);

const mockProfile = {
  id: 'profile-1',
  name: 'Test Profile',
  description: 'A test profile',
  mappings: {},
  created_at: '2025-01-01T00:00:00Z',
  updated_at: '2025-01-01T00:00:00Z',
};

const mockProfileWithMapping = {
  ...mockProfile,
  mappings: {
    '0:note:60': {
      id: 'profile-1_0:note:60',
      name: 'Test Mapping',
      midi_channel: 0,
      midi_note_or_cc: 60,
      trigger_type: 'Note',
      action: { TypeText: { text: 'Hello' } },
    },
  },
};

describe('Full Mapping Flow', () => {
  beforeEach(() => {
    vi.mocked(invoke).mockReset();
    vi.mocked(listen).mockReset();
    vi.mocked(listen).mockImplementation(() => Promise.resolve(() => {}));
  });

  it('renders dashboard and loads profiles on mount', async () => {
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      switch (cmd) {
        case 'initialize_midi': return [];
        case 'get_profiles': return [mockProfile];
        case 'get_active_profile': return mockProfile;
        default: return null;
      }
    });

    render(<Dashboard />);

    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith('initialize_midi');
      expect(invoke).toHaveBeenCalledWith('get_profiles');
      expect(invoke).toHaveBeenCalledWith('get_active_profile');
    });
  });

  it('shows profile name after loading', async () => {
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      switch (cmd) {
        case 'initialize_midi': return [];
        case 'get_profiles': return [mockProfile];
        case 'get_active_profile': return mockProfile;
        default: return null;
      }
    });

    render(<Dashboard />);

    await waitFor(() => {
      expect(screen.getAllByText('Test Profile').length).toBeGreaterThan(0);
    });
  });

  it('shows "Add Mapping" slots when profile has no mappings', async () => {
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      switch (cmd) {
        case 'initialize_midi': return [];
        case 'get_profiles': return [mockProfile];
        case 'get_active_profile': return mockProfile;
        default: return null;
      }
    });

    render(<Dashboard />);

    await waitFor(() => {
      const addButtons = screen.getAllByText('Add Mapping');
      expect(addButtons.length).toBeGreaterThan(0);
    });
  });

  it('opens MIDI value selector when clicking Add Mapping', async () => {
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      switch (cmd) {
        case 'initialize_midi': return [];
        case 'get_profiles': return [mockProfile];
        case 'get_active_profile': return mockProfile;
        default: return null;
      }
    });

    render(<Dashboard />);

    await waitFor(() => {
      expect(screen.getAllByText('Add Mapping').length).toBeGreaterThan(0);
    });

    fireEvent.click(screen.getAllByText('Add Mapping')[0]);

    await waitFor(() => {
      expect(screen.getByText('Assign MIDI Source')).toBeInTheDocument();
    });
  });

  it('opens action editor after selecting MIDI values', async () => {
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      switch (cmd) {
        case 'initialize_midi': return [];
        case 'get_profiles': return [mockProfile];
        case 'get_active_profile': return mockProfile;
        default: return null;
      }
    });

    render(<Dashboard />);

    await waitFor(() => {
      expect(screen.getAllByText('Add Mapping').length).toBeGreaterThan(0);
    });

    // Open MIDI selector
    fireEvent.click(screen.getAllByText('Add Mapping')[0]);

    await waitFor(() => {
      expect(screen.getByText('Assign MIDI Source')).toBeInTheDocument();
    });

    // Click Assign
    fireEvent.click(screen.getByText('Assign'));

    await waitFor(() => {
      expect(screen.getByTestId('action-editor-modal')).toBeInTheDocument();
    });
  });

  it('shows existing mapping in the grid', async () => {
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      switch (cmd) {
        case 'initialize_midi': return [];
        case 'get_profiles': return [mockProfileWithMapping];
        case 'get_active_profile': return mockProfileWithMapping;
        default: return null;
      }
    });

    render(<Dashboard />);

    await waitFor(() => {
      expect(screen.getByText('Test Mapping')).toBeInTheDocument();
      expect(screen.getByText('"Hello"')).toBeInTheDocument();
    });
  });

  it('opens delete confirmation when clicking delete on a mapping', async () => {
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      switch (cmd) {
        case 'initialize_midi': return [];
        case 'get_profiles': return [mockProfileWithMapping];
        case 'get_active_profile': return mockProfileWithMapping;
        default: return null;
      }
    });

    render(<Dashboard />);

    await waitFor(() => {
      expect(screen.getByText('Test Mapping')).toBeInTheDocument();
    });

    // Click the delete button (trash icon)
    const deleteBtn = screen.getByTitle('Delete');
    fireEvent.click(deleteBtn);

    await waitFor(() => {
      expect(screen.getByText('Delete Mapping')).toBeInTheDocument();
      expect(screen.getByText(/Are you sure you want to delete/)).toBeInTheDocument();
    });
  });

  it('calls delete API and refreshes when confirming delete', async () => {
    let deleteCount = 0;
    vi.mocked(invoke).mockImplementation(async (cmd: string, _args?: unknown) => {
      switch (cmd) {
        case 'initialize_midi': return [];
        case 'get_profiles': return [mockProfileWithMapping];
        case 'get_active_profile':
          return deleteCount > 0 ? mockProfile : mockProfileWithMapping;
        case 'delete_mapping':
          deleteCount++;
          return undefined;
        default: return null;
      }
    });

    render(<Dashboard />);

    await waitFor(() => {
      expect(screen.getByText('Test Mapping')).toBeInTheDocument();
    });

    // Open delete modal
    fireEvent.click(screen.getByTitle('Delete'));

    await waitFor(() => {
      expect(screen.getByText('Delete Mapping')).toBeInTheDocument();
    });

    // Confirm delete
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));

    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith('delete_mapping', { mappingId: 'profile-1_0:note:60' });
      expect(deleteCount).toBe(1);
    });
  });

  it('enables MIDI when toggle clicked and devices found', async () => {
    let initCount = 0;
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      switch (cmd) {
        case 'initialize_midi':
          initCount++;
          return initCount > 1 ? ['Device 1'] : [];
        case 'get_profiles': return [mockProfile];
        case 'get_active_profile': return mockProfile;
        default: return null;
      }
    });

    render(<Dashboard />);

    await waitFor(() => {
      expect(screen.getByTitle('Enable MIDI')).toBeInTheDocument();
    });

    // Click toggle to enable
    fireEvent.click(screen.getByTitle('Enable MIDI'));

    await waitFor(() => {
      expect(screen.getByTitle('Disable MIDI')).toBeInTheDocument();
    });
  });

  /** Renders with a backend that has one mapping; `overrides` replaces single commands. */
  function renderWithMapping(overrides: Record<string, () => unknown> = {}) {
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (overrides[cmd]) return overrides[cmd]();
      switch (cmd) {
        case 'initialize_midi': return ['Device 1'];
        case 'get_profiles': return [mockProfileWithMapping];
        case 'get_active_profile': return mockProfileWithMapping;
        case 'create_profile': return 'profile-2';
        default: return null;
      }
    });
    render(<Dashboard />);
  }
  const callsTo = (cmd: string) => vi.mocked(invoke).mock.calls.filter(([name]) => name === cmd);

  it('loads profiles even when MIDI fails', async () => {
    renderWithMapping({ initialize_midi: () => { throw new Error('port in use'); } });
    expect(await screen.findByText('Test Mapping')).toBeInTheDocument();
    expect(await screen.findByText(/port in use/)).toBeInTheDocument();
  });

  it('does not restart MIDI when a profile is created', async () => {
    renderWithMapping();
    await screen.findByText('Test Mapping');
    fireEvent.click(screen.getByText('Profile Select'));
    fireEvent.click(screen.getByTestId('create-profile-btn'));
    fireEvent.change(screen.getByTestId('profile-name-input'), { target: { value: 'New' } });
    fireEvent.click(screen.getByTestId('profile-create-submit'));
    await waitFor(() => expect(callsTo('get_profiles')).toHaveLength(2));
    expect(invoke).toHaveBeenCalledWith('set_active_profile', { profileId: 'profile-2' });
    expect(callsTo('initialize_midi')).toHaveLength(1);
  });

  it('turning MIDI off closes the ports', async () => {
    renderWithMapping();
    fireEvent.click(await screen.findByTitle('Disable MIDI'));
    expect(await screen.findByTitle('Enable MIDI')).toBeInTheDocument();
    expect(callsTo('stop_midi')).toHaveLength(1);
  });

  it('editing overwrites the mapping without deleting it first', async () => {
    renderWithMapping();
    fireEvent.click(await screen.findByText('Test Mapping'));
    fireEvent.change(screen.getByTestId('mapping-name-input'), { target: { value: 'Renamed' } });
    fireEvent.click(screen.getByTestId('action-editor-save-btn'));
    await waitFor(() => expect(callsTo('add_mapping_to_profile')).toHaveLength(1));
    expect(callsTo('add_mapping_to_profile')[0][1]).toMatchObject({
      mapping: { name: 'Renamed', midi_channel: 0, midi_note_or_cc: 60, trigger_type: 'Note' },
    });
    expect(callsTo('delete_mapping')).toHaveLength(0);
  });

  it('separates notes from CCs and rejects out-of-range input', async () => {
    renderWithMapping();
    fireEvent.click(await screen.findByText('Add Mapping'));
    const assign = () => fireEvent.click(screen.getByTestId('midi-selector-assign'));

    assign(); // CH 1 note 60 is taken
    expect(screen.getByTestId('midi-selector-error')).toHaveTextContent('already used by "Test Mapping"');

    fireEvent.change(screen.getByTestId('midi-channel-input'), { target: { value: '17' } });
    assign();
    expect(screen.getByTestId('midi-selector-error')).toHaveTextContent('between 1 and 16');

    fireEvent.change(screen.getByTestId('midi-channel-input'), { target: { value: '1' } });
    fireEvent.change(screen.getByTestId('midi-trigger-select'), { target: { value: 'ControlChange' } });
    assign();
    expect(screen.getByTestId('action-editor-modal')).toHaveTextContent('CH 01 : CC 60');
  });

  it('captures the native cursor position for mouse clicks', async () => {
    renderWithMapping({ get_cursor_position: () => [2500, -40] });
    fireEvent.click(await screen.findByText('Test Mapping'));
    fireEvent.change(screen.getByTestId('action-type-select'), { target: { value: 'MouseClick' } });
    vi.useFakeTimers();
    try {
      fireEvent.click(screen.getByText('Pick Point on Screen'));
      for (let i = 0; i < 3; i++) await act(() => vi.advanceTimersByTimeAsync(1000));
    } finally {
      vi.useRealTimers();
    }
    expect(screen.getByDisplayValue('2500')).toBeInTheDocument();
    expect(screen.getByDisplayValue('-40')).toBeInTheDocument();
    expect(screen.getByText('Pick Point on Screen')).toBeInTheDocument();
  });

  it('keeps data-testid="midi-monitor" on the Live MIDI panel', async () => {
    renderWithMapping();
    expect(await screen.findByTestId('midi-monitor')).toBeInTheDocument();
  });

  it('focuses key input on Capture and captures Escape without closing ActionEditor', async () => {
    renderWithMapping();
    fireEvent.click(await screen.findByText('Test Mapping'));
    fireEvent.change(screen.getByTestId('action-type-select'), { target: { value: 'KeyboardShortcut' } });

    const captureBtn = screen.getByRole('button', { name: 'Capture' });
    const keyInput = screen.getByLabelText('Keys');

    fireEvent.mouseDown(captureBtn);
    fireEvent.click(captureBtn);
    expect(captureBtn).toHaveAttribute('aria-pressed', 'true');
    expect(keyInput).toHaveFocus();

    fireEvent.keyDown(keyInput, { key: 'Escape' });
    expect(screen.getByTestId('action-editor-modal')).toBeInTheDocument();
    expect(captureBtn).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByText('esc')).toBeInTheDocument();
  });

  it('cancels Pick Point countdown on Escape without closing ActionEditor', async () => {
    renderWithMapping();
    fireEvent.click(await screen.findByText('Test Mapping'));
    fireEvent.change(screen.getByTestId('action-type-select'), { target: { value: 'MouseClick' } });

    fireEvent.click(screen.getByText('Pick Point on Screen'));
    expect(screen.getByText(/Hold the mouse over the target/)).toBeInTheDocument();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.getByTestId('action-editor-modal')).toBeInTheDocument();
    expect(screen.getByText('Pick Point on Screen')).toBeInTheDocument();
  });

  it('does not open editor when pressing Enter on Delete button inside a mapping card', async () => {
    renderWithMapping();
    await screen.findByText('Test Mapping');

    const deleteBtn = screen.getByTestId('mapping-delete-btn');
    fireEvent.keyDown(deleteBtn, { key: 'Enter' });
    expect(screen.queryByTestId('action-editor-modal')).not.toBeInTheDocument();
  });

  it('does not close ActionEditor when clicking the backdrop overlay', async () => {
    renderWithMapping();
    fireEvent.click(await screen.findByText('Test Mapping'));
    const overlay = screen.getByTestId('action-editor-modal');
    fireEvent.click(overlay);
    expect(screen.getByTestId('action-editor-modal')).toBeInTheDocument();
  });

  it('learns MIDI channel, trigger type, and value from incoming MIDI events', async () => {
    let emitMidi: Parameters<typeof listen>[1] | undefined;
    vi.mocked(listen).mockImplementation(async (eventName, cb) => {
      if (eventName === 'midi-event') {
        emitMidi = cb;
      }
      return () => {};
    });

    renderWithMapping();
    fireEvent.click(await screen.findByText('Add Mapping'));

    const learnBtn = screen.getByTestId('midi-learn-btn');
    expect(learnBtn).not.toBeDisabled();
    fireEvent.click(learnBtn);
    expect(learnBtn).toHaveAttribute('aria-pressed', 'true');

    // Escape cancels Learn mode without closing the modal
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.getByTestId('midi-selector-modal')).toBeInTheDocument();
    expect(learnBtn).toHaveAttribute('aria-pressed', 'false');

    // Re-enter Learn mode; NoteOff and CC < 64 should be ignored
    fireEvent.click(learnBtn);
    act(() => {
      emitMidi?.({
        event: 'midi-event',
        id: 0,
        payload: {
          device_name: 'Device 1', timestamp: 0, message_type: MidiMessageType.NoteOff,
          channel: 3, data1: 72, data2: 0, velocity: 0,
        },
      });
      emitMidi?.({
        event: 'midi-event',
        id: 1,
        payload: {
          device_name: 'Device 1', timestamp: 0, message_type: MidiMessageType.ControlChange,
          channel: 3, data1: 10, data2: 63, velocity: 63,
        },
      });
    });
    expect(learnBtn).toHaveAttribute('aria-pressed', 'true');

    // ControlChange >= 64 fills in the selector and exits Learn mode
    act(() => {
      emitMidi?.({
        event: 'midi-event',
        id: 2,
        payload: {
          device_name: 'Device 1', timestamp: 0, message_type: MidiMessageType.ControlChange,
          channel: 2, data1: 74, data2: 127, velocity: 127,
        },
      });
    });
    expect(learnBtn).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('midi-channel-input')).toHaveValue(3);
    expect(screen.getByTestId('midi-trigger-select')).toHaveValue('ControlChange');
    expect(screen.getByTestId('midi-value-input')).toHaveValue(74);
    expect(screen.getByTestId('midi-learn-status')).toHaveTextContent('CH 03 : CC 74');
    expect(invoke).toHaveBeenCalledWith('set_midi_learn_mode', { enabled: true });
    expect(invoke).toHaveBeenCalledWith('set_midi_learn_mode', { enabled: false });
  });

  it('rebinds an existing mapping via Change + MIDI Learn inside ActionEditor', async () => {
    let emitMidi: Parameters<typeof listen>[1] | undefined;
    vi.mocked(listen).mockImplementation(async (eventName, cb) => {
      if (eventName === 'midi-event') {
        emitMidi = cb;
      }
      return () => {};
    });

    renderWithMapping();
    fireEvent.click(await screen.findByText('Test Mapping'));

    const changeBtn = screen.getByTestId('change-midi-source-btn');
    fireEvent.click(changeBtn);

    const learnBtn = screen.getByTestId('editor-midi-learn-btn');
    expect(learnBtn).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(learnBtn);
    expect(learnBtn).toHaveAttribute('aria-pressed', 'true');
    expect(invoke).toHaveBeenCalledWith('set_midi_learn_mode', { enabled: true });

    act(() => {
      emitMidi?.({
        event: 'midi-event',
        id: 0,
        payload: {
          device_name: 'Device 1', timestamp: 0, message_type: MidiMessageType.NoteOn,
          channel: 1, data1: 65, data2: 100, velocity: 100,
        },
      });
    });

    expect(learnBtn).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('editor-source-badge')).toHaveTextContent('CH 02 : Note 65');
    expect(invoke).toHaveBeenCalledWith('set_midi_learn_mode', { enabled: false });

    fireEvent.click(screen.getByTestId('action-editor-save-btn'));
    await waitFor(() => expect(callsTo('add_mapping_to_profile')).toHaveLength(1));
    expect(callsTo('add_mapping_to_profile')[0][1]).toMatchObject({
      mapping: {
        id: 'profile-1_0:note:60',
        name: 'Test Mapping',
        midi_channel: 1,
        midi_note_or_cc: 65,
        trigger_type: 'Note',
      },
    });
  });
});
