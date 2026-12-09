import { AlertCircle, CheckCircle2, Info, AlertTriangle, X } from 'lucide-react';
import { useToastStore } from '../stores/toastStore';

export function ToastContainer() {
  const toasts = useToastStore((s) => s.toasts);
  const dismissToast = useToastStore((s) => s.dismissToast);

  if (toasts.length === 0) return null;

  return (
    <div
      className="fixed bottom-4 right-4 z-50 flex flex-col gap-2 w-full max-w-sm px-4 sm:px-0 pointer-events-none"
      aria-live="polite"
      aria-atomic="true"
    >
      {toasts.map((toast) => {
        const Icon =
          toast.variant === 'success'
            ? CheckCircle2
            : toast.variant === 'error'
              ? AlertCircle
              : toast.variant === 'warning'
                ? AlertTriangle
                : Info;

        const iconColor =
          toast.variant === 'success'
            ? 'text-emerald-700'
            : toast.variant === 'error'
              ? 'text-red-700'
              : toast.variant === 'warning'
                ? 'text-amber-700'
                : 'text-neutral-700';

        return (
          <div
            key={toast.id}
            className="pointer-events-auto flex items-start gap-3 rounded-md border border-neutral-200 bg-white p-3.5 shadow-md"
            role="status"
          >
            <Icon className={`h-4 w-4 mt-0.5 shrink-0 ${iconColor}`} />
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium text-neutral-900">{toast.title}</p>
              {toast.description && (
                <p className="mt-0.5 text-xs text-neutral-600">{toast.description}</p>
              )}
            </div>
            <button
              type="button"
              onClick={() => dismissToast(toast.id)}
              aria-label="Dismiss notification"
              className="p-1 text-neutral-400 hover:text-neutral-800"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
