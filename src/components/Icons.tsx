import type { ReactNode, SVGProps } from 'react';

export type IconName =
  | 'logo'
  | 'sun'
  | 'moon'
  | 'github'
  | 'send'
  | 'replay'
  | 'play'
  | 'check'
  | 'x'
  | 'retry'
  | 'alert'
  | 'users'
  | 'inventory'
  | 'payments'
  | 'client'
  | 'gateway'
  | 'arrow'
  | 'sparkle'
  | 'bolt'
  | 'clock'
  | 'flow'
  | 'grid'
  | 'parity'
  | 'shield'
  | 'undo'
  | 'link'
  | 'info';

const PATHS: Record<Exclude<IconName, 'logo'>, ReactNode> = {
  sun: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
    </>
  ),
  moon: <path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" />,
  github: (
    <path d="M9 19c-4.3 1.4-4.3-2.5-6-3m12 5v-3.5c0-1 .1-1.4-.5-2 2.8-.3 5.5-1.4 5.5-6a4.6 4.6 0 0 0-1.3-3.2 4.2 4.2 0 0 0-.1-3.2s-1.1-.3-3.5 1.3a12.3 12.3 0 0 0-6.2 0C6.5 2.8 5.4 3.1 5.4 3.1a4.2 4.2 0 0 0-.1 3.2A4.6 4.6 0 0 0 4 9.5c0 4.6 2.7 5.7 5.5 6-.6.6-.6 1.2-.5 2V21" />
  ),
  send: <path d="M4 12l16-8-6 16-2.5-6.5L4 12z" />,
  replay: (
    <>
      <path d="M3 12a9 9 0 1 0 3-6.7" />
      <path d="M3 3v6h6" />
    </>
  ),
  play: <path d="M7 4.5v15l12-7.5-12-7.5z" />,
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  x: <path d="M6 6l12 12M18 6L6 18" />,
  retry: (
    <>
      <path d="M20 11a8 8 0 0 0-14.6-4.5M4 4v4h4" />
      <path d="M4 13a8 8 0 0 0 14.6 4.5M20 20v-4h-4" />
    </>
  ),
  alert: (
    <>
      <path d="M12 3l9.5 17h-19L12 3z" />
      <path d="M12 10v4M12 17.5v.01" />
    </>
  ),
  users: (
    <>
      <circle cx="12" cy="8" r="4" />
      <path d="M4 21c0-4.4 3.6-7 8-7s8 2.6 8 7" />
    </>
  ),
  inventory: (
    <>
      <path d="M3 7.5L12 3l9 4.5v9L12 21l-9-4.5v-9z" />
      <path d="M3 7.5l9 4.5 9-4.5M12 12v9" />
    </>
  ),
  payments: (
    <>
      <rect x="2.5" y="5" width="19" height="14" rx="2.5" />
      <path d="M2.5 10h19M6.5 15h4" />
    </>
  ),
  client: (
    <>
      <rect x="3" y="4" width="18" height="12" rx="2" />
      <path d="M8 20h8M12 16v4" />
    </>
  ),
  gateway: (
    <>
      <path d="M12 2.5l8.5 5v9L12 21.5l-8.5-5v-9L12 2.5z" />
      <path d="M8 12h8M13 9l3 3-3 3" />
    </>
  ),
  arrow: <path d="M5 12h14M13 6l6 6-6 6" />,
  sparkle: (
    <path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3zM19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8L19 16z" />
  ),
  bolt: <path d="M13 2L4 14h7l-1 8 9-12h-7l1-8z" />,
  clock: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </>
  ),
  flow: (
    <>
      <circle cx="5" cy="12" r="2.5" />
      <circle cx="19" cy="5" r="2.5" />
      <circle cx="19" cy="19" r="2.5" />
      <path d="M7.5 12h4M11.5 12c2 0 2.5-7 5-7M11.5 12c2 0 2.5 7 5 7" />
    </>
  ),
  grid: (
    <>
      <rect x="3" y="3" width="7.5" height="7.5" rx="1.5" />
      <rect x="13.5" y="3" width="7.5" height="7.5" rx="1.5" />
      <rect x="3" y="13.5" width="7.5" height="7.5" rx="1.5" />
      <rect x="13.5" y="13.5" width="7.5" height="7.5" rx="1.5" />
    </>
  ),
  parity: (
    <>
      <path d="M4 8h13M14 4.5L17.5 8 14 11.5" />
      <path d="M20 16H7M10 12.5L6.5 16l3.5 3.5" />
    </>
  ),
  shield: (
    <>
      <path d="M12 3l8 3v6c0 4.5-3.4 8-8 9-4.6-1-8-4.5-8-9V6l8-3z" />
      <path d="M8.5 12l2.5 2.5 4.5-5" />
    </>
  ),
  undo: (
    <>
      <path d="M9 14L4 9l5-5" />
      <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
    </>
  ),
  link: (
    <>
      <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1" />
      <path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />
    </>
  ),
  info: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5M12 7.5v.01" />
    </>
  ),
};

interface IconProps extends Omit<SVGProps<SVGSVGElement>, 'name'> {
  name: IconName;
  size?: number;
  /** Accessible label. Without it the icon is decorative (aria-hidden). */
  title?: string;
}

export function Icon({ name, size = 16, title, ...rest }: IconProps) {
  const a11y = title === undefined ? { 'aria-hidden': true } : { role: 'img', 'aria-label': title };
  if (name === 'logo') {
    return (
      <svg width={size} height={size} viewBox="0 0 32 32" fill="none" {...a11y} {...rest}>
        <defs>
          <linearGradient id="fs-logo-g" x1="0" y1="0" x2="32" y2="32" gradientUnits="userSpaceOnUse">
            <stop stopColor="#7c8cff" />
            <stop offset="0.5" stopColor="#a78bfa" />
            <stop offset="1" stopColor="#22d3ee" />
          </linearGradient>
        </defs>
        <rect width="32" height="32" rx="9" fill="url(#fs-logo-g)" />
        <circle cx="9" cy="16" r="2.6" fill="#fff" />
        <path d="M11.5 16h3.5c3 0 3.5-6 6.5-6M15 16c3 0 3.5 6 6.5 6" stroke="#fff" strokeWidth="2" strokeLinecap="round" />
        <circle cx="23" cy="10" r="2.2" fill="#fff" />
        <circle cx="23" cy="22" r="2.2" fill="#fff" fillOpacity="0.7" />
      </svg>
    );
  }
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={name === 'play' || name === 'send' || name === 'bolt' || name === 'sparkle' ? 1.8 : 2}
      strokeLinecap="round"
      strokeLinejoin="round"
      {...a11y}
      {...rest}
    >
      {PATHS[name]}
    </svg>
  );
}
