import { FC, useEffect, useState } from 'react';
import { actionApi } from '../services/api';

interface PointSelectorProps {
  mouseX: number;
  mouseY: number;
  onPositionChange: (x: number, y: number) => void;
}

const COUNTDOWN_SECONDS = 3;
const labelCls = 'font-mono text-[10px] font-bold uppercase tracking-[0.2em] text-primary/60';
const inputCls = 'w-full bg-surface-container-high border border-outline-variant/30 focus:border-primary-container text-on-surface text-sm px-3 py-1.5 rounded-lg outline-none';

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
      if (e.key === 'Escape') setSecondsLeft(null);
    };
    document.addEventListener('keydown', handleEscape);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      document.removeEventListener('keydown', handleEscape);
    };
    // The countdown must not restart when the parent re-renders.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [secondsLeft]);

  return (
    <div className="space-y-2">
      <span className={labelCls}>Click Position</span>
      <button
        type="button"
        onClick={() => { setError(''); setSecondsLeft(secondsLeft === null ? COUNTDOWN_SECONDS : null); }}
        className="w-full px-3 py-1.5 rounded-lg bg-primary-container/10 border border-primary-container/30 text-primary-container font-bold text-xs hover:bg-primary-container/20 transition-all"
      >
        {secondsLeft === null ? 'Pick Point on Screen' : `Hold the mouse over the target… ${secondsLeft}`}
      </button>
      <p className="text-xs text-on-surface-variant">
        Click the button, then point at the target anywhere on screen. The position is captured
        after {COUNTDOWN_SECONDS} seconds. Click again or press Escape to cancel.
      </p>
      <div className="grid grid-cols-2 gap-4">
        <label className="space-y-1">
          <span className={labelCls}>X</span>
          <input type="number" value={mouseX} onChange={(e) => onPositionChange(Number(e.target.value), mouseY)} className={inputCls} />
        </label>
        <label className="space-y-1">
          <span className={labelCls}>Y</span>
          <input type="number" value={mouseY} onChange={(e) => onPositionChange(mouseX, Number(e.target.value))} className={inputCls} />
        </label>
      </div>
      {error && <p className="text-xs text-error">{error}</p>}
    </div>
  );
};

export default PointSelector;
