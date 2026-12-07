import { X } from 'lucide-react';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useT } from '../i18n';
import { cn } from './cn';
import { uiMessages } from './messages';

export type ToastInput = {
  message: string;
  /** A link-like action in the toast, e.g. "View Acme Sport". */
  action?: { label: string; onSelect: () => void };
  /** Milliseconds before it goes away; 4 s by default, 10 s for create toasts (F25 §12.8.1). */
  durationMs?: number;
};

type ToastItem = ToastInput & { id: number };

const ToastContext = createContext<{ show: (toast: ToastInput) => void } | null>(null);

export function useToast() {
  const value = useContext(ToastContext);
  if (!value) throw new Error('useToast needs a ToastProvider');
  return value;
}

const MAX_VISIBLE = 3;

/** Toasts, bottom-right, announced politely; they pause while hovered or focused (F25 §12.15). */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const nextId = useRef(1);
  const show = (toast: ToastInput) => {
    const id = nextId.current++;
    setItems((current) => [...current.slice(-(MAX_VISIBLE - 1)), { ...toast, id }]);
  };
  const dismiss = (id: number) => {
    setItems((current) => current.filter((item) => item.id !== id));
  };
  return (
    <ToastContext value={{ show }}>
      {children}
      <div
        role="region"
        aria-live="polite"
        className="pointer-events-none fixed right-4 bottom-4 z-[60] flex flex-col items-end gap-2"
      >
        {items.map((item) => (
          <ToastCard key={item.id} item={item} onDismiss={dismiss} />
        ))}
      </div>
    </ToastContext>
  );
}

function ToastCard({ item, onDismiss }: { item: ToastItem; onDismiss: (id: number) => void }) {
  const t = useT();
  const [paused, setPaused] = useState(false);
  const { id, durationMs = 4000 } = item;
  // A timer is a thing outside React: the effect starts it and cancels it while paused or gone.
  useEffect(() => {
    if (paused) return;
    const timer = setTimeout(() => {
      onDismiss(id);
    }, durationMs);
    return () => {
      clearTimeout(timer);
    };
  }, [paused, id, durationMs, onDismiss]);
  return (
    <div
      className={cn(
        'bg-inverse-bg text-inverse-fg pointer-events-auto flex max-w-sm items-center gap-3 rounded-lg px-3.5 py-2.5 text-sm shadow-lg',
      )}
      onMouseEnter={() => {
        setPaused(true);
      }}
      onMouseLeave={() => {
        setPaused(false);
      }}
      onFocus={() => {
        setPaused(true);
      }}
      onBlur={() => {
        setPaused(false);
      }}
    >
      <span>{item.message}</span>
      {item.action ? (
        <button
          type="button"
          className="font-medium underline underline-offset-2"
          onClick={() => {
            item.action?.onSelect();
            onDismiss(id);
          }}
        >
          {item.action.label}
        </button>
      ) : null}
      <button
        type="button"
        aria-label={t(uiMessages.close)}
        className="opacity-70 hover:opacity-100"
        onClick={() => {
          onDismiss(id);
        }}
      >
        <X className="size-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}
