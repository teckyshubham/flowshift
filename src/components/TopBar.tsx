import type { Theme } from '../lib/theme.js';
import type { TabId } from '../state/url.js';
import { Icon } from './Icons.js';
import { Tabs, type TabItem } from './Tabs.js';

export const APP_TABS: readonly TabItem<TabId>[] = [
  { id: 'flow', label: <><Icon name="flow" size={15} /> Flow</> },
  { id: 'matrix', label: <><Icon name="grid" size={15} /> Failure matrix</> },
  { id: 'parity', label: <><Icon name="parity" size={15} /> Parity check</> },
  { id: 'ai', label: <><Icon name="sparkle" size={15} /> AI detect</> },
];

interface TopBarProps {
  tab: TabId;
  onTab: (t: TabId) => void;
  theme: Theme;
  onToggleTheme: () => void;
}

export function TopBar({ tab, onTab, theme, onToggleTheme }: TopBarProps) {
  return (
    <header className="topbar" role="banner">
      <a className="brand" href="#t=flow" aria-label="FlowShift home" onClick={(e) => { e.preventDefault(); onTab('flow'); }}>
        <Icon name="logo" size={30} />
        <span className="brand__text">
          <span className="brand__name">FlowShift</span>
          <span className="brand__tagline">API migration flow visualizer</span>
        </span>
      </a>
      <nav className="topbar__nav" aria-label="Views">
        <Tabs items={APP_TABS} value={tab} onChange={onTab} label="Views" idPrefix="app" />
      </nav>
      <div className="topbar__actions">
        <button
          type="button"
          className="icon-btn"
          onClick={onToggleTheme}
          aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
          title={theme === 'dark' ? 'Light theme' : 'Dark theme'}
        >
          <Icon name={theme === 'dark' ? 'sun' : 'moon'} size={17} />
        </button>
        <a
          className="icon-btn"
          href="https://github.com/teckyshubham/flowshift"
          target="_blank"
          rel="noreferrer"
          aria-label="FlowShift on GitHub (opens in a new tab)"
          title="GitHub"
        >
          <Icon name="github" size={17} />
        </a>
      </div>
    </header>
  );
}
