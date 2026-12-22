import React, { useId } from 'react';
import { ScriptType } from '../../types';

interface ScriptExecutionEditorProps {
  scriptType: ScriptType;
  scriptContent: string;
  errors: Record<string, string>;
  onScriptTypeChange: (scriptType: ScriptType) => void;
  onScriptContentChange: (content: string) => void;
  onErrorClear: (field: string) => void;
}

const ScriptExecutionEditor: React.FC<ScriptExecutionEditorProps> = ({
  scriptType,
  scriptContent,
  errors,
  onScriptTypeChange,
  onScriptContentChange,
  onErrorClear,
}) => {
  const typeId = useId();
  const contentId = useId();
  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <label htmlFor={typeId} className="block text-xs font-medium text-muted">Script type</label>
        <div className="relative">
          <select
            id={typeId}
            value={scriptType}
            onChange={(e) => onScriptTypeChange(e.target.value as ScriptType)}
            className="field-input"
          >
            <option value={ScriptType.PowerShell}>PowerShell (Windows)</option>
            <option value={ScriptType.Bash}>Bash (Linux/macOS)</option>
            <option value={ScriptType.Cmd}>Command Prompt (Windows)</option>
          </select>
          <span className="material-symbols-outlined absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none text-muted text-base" aria-hidden="true">
            expand_more
          </span>
        </div>
      </div>
      <div className="space-y-1.5">
        <label htmlFor={contentId} className="block text-xs font-medium text-muted">Script content</label>
        <textarea
          id={contentId}
          value={scriptContent}
          aria-invalid={errors.scriptContent ? 'true' : 'false'}
          onChange={(e) => { onScriptContentChange(e.target.value); if (errors.scriptContent) onErrorClear('scriptContent'); }}
          placeholder="Enter your script commands…"
          rows={6}
          className="field-input measured"
        />
        {errors.scriptContent && <p role="alert" className="text-xs text-bad">{errors.scriptContent}</p>}
      </div>
    </div>
  );
};

export default ScriptExecutionEditor;
