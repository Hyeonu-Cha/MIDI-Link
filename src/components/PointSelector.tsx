import { FC, useEffect, useState } from 'react';
import { actionApi } from '../services/api';

interface PointSelectorProps {
  mouseX: number;
  mouseY: number;
  onPositionChange: (x: number, y: number) => void;
}

const COUNTDOWN_SECONDS = 3;

/**
 * Reads the real cursor position after a countdown. Clicks in the webview cannot be
 * used: they are window-relative CSS pixels and cannot reach outside the window.
 */
const PointSelector: FC<PointSelectorProps> = ({ mouseX, mouseY, onPositionChange }) => {
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (secondsLeft === null) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      if (secondsLeft > 1) {
        setSecondsLeft(secondsLeft - 1);
        return;
      }
      try {
        const [x, y] = await actionApi.getCursorPosition();
        if (!cancelled) onPositionChange(x, y);
      } catch (e) {
        if (!cancelled) setError(`Could not read the cursor position: ${e}`);
      }
      if (!cancelled) setSecondsLeft(null);
    }, 1000);
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        setSecondsLeft(null);
      }
    };
    document.addEventListener('keydown', handleEscape, true);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      document.removeEventListener('keydown', handleEscape, true);
    };
    // The countdown must not restart when the parent re-renders.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [secondsLeft]);

  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <span className="block text-xs font-medium text-muted">Click position</span>
        <button
          type="button"
          onClick={() => { setError(''); setSecondsLeft(secondsLeft === null ? COUNTDOWN_SECONDS : null); }}
          className={`w-full h-9 px-3 rounded-control border text-sm font-medium transition-colors ${
            secondsLeft !== null
              ? 'bg-cool-soft border-cool text-cool'
              : 'bg-paper-3 border-rule-2 text-ink-2 hover:text-ink hover:border-muted'
          }`}
        >
          {secondsLeft === null ? 'Pick Point on Screen' : `Hold the mouse over the target… ${secondsLeft}`}
        </button>
        <p className="text-xs text-muted">
          Click the button, then point at the target anywhere on screen. The position is captured
          after {COUNTDOWN_SECONDS} seconds. Click again or press Escape to cancel.
        </p>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <label className="space-y-1.5">
          <span className="block text-xs font-medium text-muted">X</span>
          <input
            type="number"
            value={mouseX}
            onChange={(e) => onPositionChange(Number(e.target.value), mouseY)}
            className="field-input measured"
          />
        </label>
        <label className="space-y-1.5">
          <span className="block text-xs font-medium text-muted">Y</span>
          <input
            type="number"
            value={mouseY}
            onChange={(e) => onPositionChange(mouseX, Number(e.target.value))}
            className="field-input measured"
          />
        </label>
      </div>
      {error && <p role="alert" className="text-xs text-bad">{error}</p>}
    </div>
  );
};

export default PointSelector;
