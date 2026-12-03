import { AlertCircle, AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';

export type NotificationVariant = 'success' | 'warning' | 'error' | 'info';

export interface NotificationBannerProps {
  variant: NotificationVariant;
  title?: string;
  message?: string;
  items?: string[];
  action?: {
    label: string;
    onClick: () => void;
  };
  onDismiss?: () => void;
  className?: string;
}

const VARIANT_STYLES: Record<
  NotificationVariant,
  {
    badge: string;
    title: string;
    Icon: typeof CheckCircle2;
  }
> = {
  success: {
    badge: 'bg-[var(--ok-soft)] text-[var(--ok)] ring-1 ring-[var(--ok-border)]',
    title: 'text-[var(--ink)]',
    Icon: CheckCircle2,
  },
  warning: {
    badge: 'bg-[var(--warn-soft)] text-[var(--warn)] ring-1 ring-[var(--warn-border)]',
    title: 'text-[var(--ink)]',
    Icon: AlertTriangle,
  },
  error: {
    badge: 'bg-[var(--danger-soft)] text-[var(--danger)] ring-1 ring-[var(--danger-border)]',
    title: 'text-[var(--danger)]',
    Icon: AlertCircle,
  },
  info: {
    badge: 'bg-[var(--info-soft)] text-[var(--info)] ring-1 ring-[var(--info-border)]',
    title: 'text-[var(--ink)]',
    Icon: Info,
  },
};

export function NotificationBanner({
  variant,
  title,
  message,
  items,
  action,
  onDismiss,
  className = '',
}: NotificationBannerProps) {
  const style = VARIANT_STYLES[variant];
  const Icon = style.Icon;
  const isAlert = variant === 'error' || variant === 'warning';

  return (
    <div
      role={isAlert ? 'alert' : 'status'}
      aria-live={isAlert ? 'assertive' : 'polite'}
      className={`kiosk-fade-up flex items-center gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2.5 text-xs shadow-xs ${className}`}
    >
      <span
        className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-lg ${style.badge}`}
        aria-hidden="true"
      >
        <Icon className="h-3.5 w-3.5" />
      </span>

      <div className="min-w-0 flex-1 space-y-0.5">
        {title && <p className={`font-semibold leading-snug ${style.title}`}>{title}</p>}
        {message && (
          <p
            className={`leading-snug ${
              title
                ? 'text-[var(--ink-secondary)]'
                : variant === 'error'
                  ? 'font-medium text-[var(--danger)]'
                  : 'font-medium text-[var(--ink)]'
            }`}
          >
            {message}
          </p>
        )}
        {items && items.length > 0 && (
          <ul className="list-disc space-y-0.5 pl-4 leading-snug text-[var(--ink-secondary)]">
            {items.map((item, idx) => (
              <li key={idx}>{item}</li>
            ))}
          </ul>
        )}
      </div>

      {action && (
        <button
          type="button"
          onClick={action.onClick}
          className="shrink-0 rounded-lg px-2.5 py-1 text-xs font-semibold text-[var(--accent)] transition hover:bg-[var(--accent-soft)]"
        >
          {action.label}
        </button>
      )}

      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss notification"
          className="shrink-0 rounded-md p-1 text-[var(--ink-muted)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
