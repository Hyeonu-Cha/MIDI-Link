import React, { useId } from 'react';
import PointSelector from '../PointSelector';

interface MouseClickEditorProps {
  mouseButton: string;
  mouseX: number;
  mouseY: number;
  onMouseButtonChange: (button: string) => void;
  onPositionChange: (x: number, y: number) => void;
}

const MouseClickEditor: React.FC<MouseClickEditorProps> = ({
  mouseButton,
  mouseX,
  mouseY,
  onMouseButtonChange,
  onPositionChange,
}) => {
  const buttonId = useId();
  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <label htmlFor={buttonId} className="block text-xs font-medium text-muted">Mouse button</label>
        <div className="relative">
          <select
            id={buttonId}
            value={mouseButton}
            onChange={(e) => onMouseButtonChange(e.target.value)}
            className="field-input"
          >
            <option value="left">Left</option>
            <option value="right">Right</option>
            <option value="middle">Middle</option>
          </select>
          <span className="material-symbols-outlined absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none text-muted text-base" aria-hidden="true">
            expand_more
          </span>
        </div>
      </div>
      <PointSelector
        mouseX={mouseX}
        mouseY={mouseY}
        onPositionChange={onPositionChange}
      />
    </div>
  );
};

export default MouseClickEditor;
