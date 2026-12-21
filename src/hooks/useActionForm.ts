import { useState, useEffect } from 'react';
import { Action, ActionMapping, SystemCommandType, ScriptType, MacroStep } from '../types';
import { joinArgs } from '../utils/args';

export interface ActionFormState {
  actionType: string;
  mappingName: string;
  // Keyboard Shortcut fields
  keys: string[];
  modifiers: string[];
  // Application Launch fields
  appPath: string;
  appArgs: string;
  // URL fields
  url: string;
  // Text fields
  text: string;
  // Mouse Click fields
  mouseButton: string;
  mouseX: number;
  mouseY: number;
  // System Command fields
  systemCommand: SystemCommandType;
  // Multi-step Macro fields
  macroSteps: MacroStep[];
  isMultiAction: boolean;
  // Script Execution fields
  scriptType: ScriptType;
  scriptContent: string;
  // Validation state
  errors: Record<string, string>;
}

const DEFAULT_STATE: ActionFormState = {
  actionType: 'KeyboardShortcut',
  mappingName: '',
  keys: [],
  modifiers: [],
  appPath: '',
  appArgs: '',
  url: '',
  text: '',
  mouseButton: 'left',
  mouseX: 0,
  mouseY: 0,
  systemCommand: SystemCommandType.VolumeUp,
  macroSteps: [],
  isMultiAction: false,
  scriptType: ScriptType.PowerShell,
  scriptContent: '',
  errors: {},
};

function fieldsFromAction(action: Action): Partial<ActionFormState> {
  if ('KeyboardShortcut' in action) {
    return { actionType: 'KeyboardShortcut', ...action.KeyboardShortcut };
  }
  if ('LaunchApplication' in action) {
    const { path, args } = action.LaunchApplication;
    return { actionType: 'LaunchApplication', appPath: path, appArgs: joinArgs(args) };
  }
  if ('OpenUrl' in action) {
    return { actionType: 'OpenUrl', url: action.OpenUrl.url };
  }
  if ('TypeText' in action) {
    return { actionType: 'TypeText', text: action.TypeText.text };
  }
  if ('MouseClick' in action) {
    const { button, x, y } = action.MouseClick;
    return { actionType: 'MouseClick', mouseButton: button, mouseX: x, mouseY: y };
  }
  if ('SystemCommand' in action) {
    return { actionType: 'SystemCommand', systemCommand: action.SystemCommand.command_type };
  }
  if ('ScriptExecution' in action) {
    const { script_type, content } = action.ScriptExecution;
    return { actionType: 'ScriptExecution', scriptType: script_type, scriptContent: content };
  }
  // Macro: the first step is edited as the primary action, the rest as additional steps
  const [first, ...rest] = action.MultiStepMacro.steps;
  if (!first) return {};
  return { ...fieldsFromAction(first.action), isMultiAction: rest.length > 0, macroSteps: rest };
}

function initialState(mapping?: ActionMapping | null): ActionFormState {
  if (!mapping) return DEFAULT_STATE;
  return { ...DEFAULT_STATE, mappingName: mapping.name, ...fieldsFromAction(mapping.action) };
}

export const useActionForm = (editingMapping?: ActionMapping | null) => {
  const [formState, setFormState] = useState<ActionFormState>(() => initialState(editingMapping));

  useEffect(() => {
    setFormState(initialState(editingMapping));
  }, [editingMapping]);

  const updateField = <K extends keyof ActionFormState>(
    field: K,
    value: ActionFormState[K]
  ) => {
    setFormState(prevState => ({ ...prevState, [field]: value }));
  };

  const setErrors = (errors: Record<string, string>) => {
    setFormState(prevState => ({ ...prevState, errors }));
  };

  const clearError = (field: string) => {
    setFormState(prevState => {
      const { [field]: _, ...rest } = prevState.errors;
      return { ...prevState, errors: rest };
    });
  };

  return {
    formState,
    updateField,
    setErrors,
    clearError,
  };
};
