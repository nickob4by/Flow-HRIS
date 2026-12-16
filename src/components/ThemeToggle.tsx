import { useEffect, useState } from 'react';
import { Moon, Sun } from 'lucide-react';

export function ThemeToggle({ compact = false }: { compact?: boolean }) {
  const [dark, setDark] = useState(() =>
    typeof document !== 'undefined'
      ? document.documentElement.classList.contains('dark')
      : false
  );

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    const meta = document.getElementById('theme-color-meta');
    if (meta) {
      meta.setAttribute('content', dark ? '#171715' : '#FFFFFF');
    }
    try {
      window.localStorage.setItem('flow_hris_theme', dark ? 'dark' : 'light');
    } catch {
      // ignore storage errors
    }
  }, [dark]);

  return (
    <button
      type="button"
      onClick={() => setDark((d) => !d)}
      aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'}
      className={`hris-btn-secondary inline-flex items-center justify-center gap-2 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
        compact ? 'min-w-[44px] px-2.5 py-2' : 'px-3 py-2'
      }`}
    >
      {dark ? (
        <>
          <Sun className="h-3.5 w-3.5 text-[var(--warn)]" aria-hidden="true" />
          {!compact && <span>Light</span>}
        </>
      ) : (
        <>
          <Moon className="h-3.5 w-3.5 text-[var(--ink-secondary)]" aria-hidden="true" />
          {!compact && <span>Dark</span>}
        </>
      )}
    </button>
  );
}
