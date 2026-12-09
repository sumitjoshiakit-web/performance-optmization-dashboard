import type { ReactNode } from 'react';
import { AlertCircle } from 'lucide-react';

export function TableSkeleton({ rows = 5, columns = 5 }: { rows?: number; columns?: number }) {
  return (
    <div className="border border-neutral-200 bg-white rounded-md overflow-hidden" aria-busy="true">
      <div className="border-b border-neutral-200 bg-neutral-50 px-4 py-3 grid gap-4" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
        {Array.from({ length: columns }).map((_, idx) => (
          <div key={idx} className="h-3.5 bg-neutral-200 rounded animate-pulse w-3/4" />
        ))}
      </div>
      <div className="divide-y divide-neutral-200">
        {Array.from({ length: rows }).map((_, rowIdx) => (
          <div
            key={rowIdx}
            className="px-4 py-3.5 grid gap-4 items-center"
            style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
          >
            {Array.from({ length: columns }).map((_, colIdx) => (
              <div
                key={colIdx}
                className={`h-3.5 bg-neutral-100 rounded animate-pulse ${
                  colIdx === 0 ? 'w-5/6' : 'w-2/3'
                }`}
              />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="border border-neutral-200 bg-white rounded-md px-6 py-10 text-center">
      <h3 className="text-sm font-semibold text-neutral-900">{title}</h3>
      <p className="mt-1.5 text-sm text-neutral-600 max-w-md mx-auto">{description}</p>
      {action && <div className="mt-5 flex justify-center">{action}</div>}
    </div>
  );
}

export function ErrorAlert({
  title = 'Unable to load data',
  message,
  onRetry,
}: {
  title?: string;
  message: string;
  onRetry?: () => void;
}) {
  return (
    <div
      role="alert"
      className="border border-red-200 bg-red-50/60 rounded-md px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
    >
      <div className="flex items-start gap-2.5">
        <AlertCircle className="h-4 w-4 text-red-700 mt-0.5 shrink-0" />
        <div>
          <p className="text-sm font-semibold text-red-900">{title}</p>
          <p className="text-sm text-red-800 mt-0.5">{message}</p>
        </div>
      </div>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="min-h-[44px] px-3.5 rounded-md border border-red-300 bg-white text-sm font-medium text-red-800 hover:bg-red-50 shrink-0 whitespace-nowrap"
        >
          Retry
        </button>
      )}
    </div>
  );
}

export function ProgressBar({
  completed,
  target,
}: {
  completed: number;
  target: number;
}) {
  const ratio = target > 0 ? Math.min(100, Math.max(0, (completed / target) * 100)) : 0;
  return (
    <div className="w-full h-1.5 bg-neutral-200 rounded-sm overflow-hidden" aria-hidden="true">
      <div
        className="h-full bg-neutral-900 transition-all duration-200"
        style={{ width: `${ratio}%` }}
      />
    </div>
  );
}
