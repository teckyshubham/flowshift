import type { ReactNode } from 'react';
import { STATUS_TEXT, statusTone, type Tone } from '../lib/labels.js';
import { Icon, type IconName } from './Icons.js';

const TONE_ICON: Record<Tone, IconName> = {
  ok: 'check',
  warn: 'alert',
  danger: 'x',
  compensate: 'undo',
  neutral: 'info',
};

interface StatusPillProps {
  status: number;
  code?: string | undefined;
  degraded?: boolean;
  size?: 'sm' | 'md' | 'lg';
  /** Show the HTTP reason phrase (e.g. "Created"). */
  reason?: boolean;
}

export function StatusPill({ status, code, degraded = false, size = 'md', reason = false }: StatusPillProps) {
  const tone = statusTone(status, degraded);
  return (
    <span className={`pill pill--${tone} pill--${size}`}>
      <Icon name={TONE_ICON[tone]} size={size === 'lg' ? 16 : 12} />
      <span className="pill__status">{status}</span>
      {reason && STATUS_TEXT[status] !== undefined && <span className="pill__reason">{STATUS_TEXT[status]}</span>}
      {code !== undefined && code !== '' && <span className="pill__code">{code}</span>}
    </span>
  );
}

export function Badge({ tone, children, title }: { tone: Tone | 'legacy' | 'new' | 'accent'; children: ReactNode; title?: string }) {
  return (
    <span className={`badge badge--${tone}`} title={title}>
      {children}
    </span>
  );
}
