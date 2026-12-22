import { FC, useEffect, useState, useCallback } from 'react';

export interface ToastMessage {
  id: number;
  text: string;
  type: 'error' | 'success' | 'info';
}

let nextId = 0;

interface ToastContainerProps {
  toasts: ToastMessage[];
  onDismiss: (id: number) => void;
}

const ToastContainer: FC<ToastContainerProps> = ({ toasts, onDismiss }) => (
  <div data-testid="toast-container" className="fixed bottom-4 right-4 z-[60] flex flex-col gap-2 max-w-sm">
    {toasts.map((toast) => (
      <ToastItem key={toast.id} toast={toast} onDismiss={onDismiss} />
    ))}
  </div>
);

const typeStyles: Record<ToastMessage['type'], string> = {
  error:   'bg-bad-soft text-bad border border-bad',
  success: 'bg-ok-soft text-ok border border-ok',
  info:    'bg-cool-soft text-cool border border-cool',
};

const ToastItem: FC<{ toast: ToastMessage; onDismiss: (id: number) => void }> = ({ toast, onDismiss }) => {
  useEffect(() => {
    const t = setTimeout(() => onDismiss(toast.id), 5000);
    return () => clearTimeout(t);
  }, [toast.id, onDismiss]);

  return (
    <div
      data-testid="toast"
      data-toast-type={toast.type}
      role={toast.type === 'error' ? 'alert' : 'status'}
      className={`toast-animate flex items-center justify-between gap-3 px-4 py-3 rounded-control cursor-pointer shadow-toast ${typeStyles[toast.type]}`}
      onClick={() => onDismiss(toast.id)}
    >
      <span className="text-xs flex-1">{toast.text}</span>
      <button
        type="button"
        aria-label="Dismiss notification"
        className="text-inherit opacity-75 hover:opacity-100 leading-none"
        onClick={(e) => { e.stopPropagation(); onDismiss(toast.id); }}
      >
        <span className="material-symbols-outlined text-base" aria-hidden="true">close</span>
      </button>
    </div>
  );
};

export function useToast() {
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const addToast = useCallback((text: string, type: ToastMessage['type'] = 'error') => {
    const id = nextId++;
    setToasts((prev) => [...prev, { id, text, type }]);
  }, []);
  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);
  return { toasts, addToast, dismissToast };
}

export default ToastContainer;
