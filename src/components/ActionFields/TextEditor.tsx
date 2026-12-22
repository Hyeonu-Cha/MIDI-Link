import React, { useId } from 'react';

interface TextEditorProps {
  text: string;
  errors: Record<string, string>;
  onTextChange: (text: string) => void;
  onErrorClear: (field: string) => void;
}

const TextEditor: React.FC<TextEditorProps> = ({ text, errors, onTextChange, onErrorClear }) => {
  const textareaId = useId();
  return (
    <div className="space-y-1.5">
      <label htmlFor={textareaId} className="block text-xs font-medium text-muted">Text to type</label>
      <textarea
        id={textareaId}
        value={text}
        aria-invalid={errors.text ? 'true' : 'false'}
        onChange={(e) => { onTextChange(e.target.value); if (errors.text) onErrorClear('text'); }}
        placeholder="Enter the text to type…"
        rows={3}
        className="field-input"
      />
      {errors.text && <p role="alert" className="text-xs text-bad">{errors.text}</p>}
    </div>
  );
};

export default TextEditor;
