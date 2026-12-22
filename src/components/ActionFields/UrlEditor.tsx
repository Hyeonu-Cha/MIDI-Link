import React, { useId } from 'react';

interface UrlEditorProps {
  url: string;
  errors: Record<string, string>;
  onUrlChange: (url: string) => void;
  onErrorClear: (field: string) => void;
}

const UrlEditor: React.FC<UrlEditorProps> = ({ url, errors, onUrlChange, onErrorClear }) => {
  const inputId = useId();
  return (
    <div className="space-y-1.5">
      <label htmlFor={inputId} className="block text-xs font-medium text-muted">URL</label>
      <input
        id={inputId}
        type="url"
        value={url}
        aria-invalid={errors.url ? 'true' : 'false'}
        onChange={(e) => { onUrlChange(e.target.value); if (errors.url) onErrorClear('url'); }}
        placeholder="https://example.com"
        className="field-input measured"
      />
      {errors.url && <p role="alert" className="text-xs text-bad">{errors.url}</p>}
    </div>
  );
};

export default UrlEditor;
