import { useMemo, useState } from 'react';
import { tokenizeJson } from '../lib/json.js';
import { Icon } from './Icons.js';

interface JsonViewProps {
  value: unknown;
  label: string;
  /** Show a copy button. */
  copyable?: boolean;
  compact?: boolean;
}

export function JsonView({ value, label, copyable = false, compact = false }: JsonViewProps) {
  const tokens = useMemo(() => tokenizeJson(value), [value]);
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(value, null, 2));
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    } catch {
      // Clipboard blocked: nothing to do.
    }
  };
  return (
    <div className={`json${compact ? ' json--compact' : ''}`}>
      {copyable && (
        <button type="button" className="json__copy" onClick={() => void copy()} aria-label={`Copy ${label}`}>
          <Icon name={copied ? 'check' : 'link'} size={12} /> {copied ? 'Copied' : 'Copy'}
        </button>
      )}
      <pre aria-label={label} tabIndex={0}>
        <code>
          {tokens.map((t, i) =>
            t.kind === 'punct' ? (
              t.text
            ) : (
              <span key={i} className={`j-${t.kind}`}>
                {t.text}
              </span>
            ),
          )}
        </code>
      </pre>
    </div>
  );
}
