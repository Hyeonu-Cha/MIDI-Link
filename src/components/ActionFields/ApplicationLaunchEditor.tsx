import React, { useId } from 'react';
import { open } from '@tauri-apps/plugin-dialog';

interface ApplicationLaunchEditorProps {
  appPath: string;
  appArgs: string;
  errors: Record<string, string>;
  onAppPathChange: (appPath: string) => void;
  onAppArgsChange: (appArgs: string) => void;
  onErrorClear: (field: string) => void;
}

function getAppPickerConfig(): { filters: { name: string; extensions: string[] }[]; placeholder: string } {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  if (/Mac/i.test(ua)) {
    return {
      filters: [
        { name: 'Applications', extensions: ['app'] },
        { name: 'All Files', extensions: ['*'] },
      ],
      placeholder: '/Applications/App.app',
    };
  }
  if (/Linux/i.test(ua)) {
    return {
      filters: [{ name: 'All Files', extensions: ['*'] }],
      placeholder: '/usr/bin/app',
    };
  }
  return {
    filters: [
      { name: 'Applications', extensions: ['exe', 'bat', 'cmd'] },
      { name: 'All Files', extensions: ['*'] },
    ],
    placeholder: 'C:\\Program Files\\App\\app.exe',
  };
}

const ApplicationLaunchEditor: React.FC<ApplicationLaunchEditorProps> = ({
  appPath,
  appArgs,
  errors,
  onAppPathChange,
  onAppArgsChange,
  onErrorClear,
}) => {
  const pathId = useId();
  const argsId = useId();
  const pickerConfig = getAppPickerConfig();

  const handleBrowse = async () => {
    const selected = await open({
      multiple: false,
      filters: pickerConfig.filters,
    });
    if (selected) {
      onAppPathChange(selected as string);
      onErrorClear('appPath');
    }
  };

  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <label htmlFor={pathId} className="block text-xs font-medium text-muted">Application path</label>
        <div className="flex gap-2">
          <input
            id={pathId}
            type="text"
            value={appPath}
            aria-invalid={errors.appPath ? 'true' : 'false'}
            onChange={(e) => { onAppPathChange(e.target.value); if (errors.appPath) onErrorClear('appPath'); }}
            placeholder={pickerConfig.placeholder}
            className="field-input measured flex-1 min-w-0"
          />
          <button
            type="button"
            onClick={handleBrowse}
            className="h-9 w-9 inline-flex items-center justify-center rounded-control bg-paper-3 border border-rule-2 hover:border-muted text-ink-2 hover:text-ink transition-colors flex-shrink-0"
            title="Browse for application"
            aria-label="Browse for application"
          >
            <span className="material-symbols-outlined text-base" aria-hidden="true">folder_open</span>
          </button>
        </div>
        {errors.appPath && <p role="alert" className="text-xs text-bad">{errors.appPath}</p>}
      </div>
      <div className="space-y-1.5">
        <label htmlFor={argsId} className="block text-xs font-medium text-muted">Arguments (optional)</label>
        <input
          id={argsId}
          type="text"
          value={appArgs}
          onChange={(e) => onAppArgsChange(e.target.value)}
          placeholder="--arg1 value1 --arg2"
          className="field-input measured"
        />
      </div>
    </div>
  );
};

export default ApplicationLaunchEditor;
