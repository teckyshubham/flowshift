import { useId, useState } from 'react';
import { CATALOG, USERS, type OrderRequest } from '../../shared/contract.js';
import { formatCents } from '../lib/format.js';

interface RequestFormProps {
  request: OrderRequest;
  onChange: (patch: Partial<OrderRequest>) => void;
}

const CUSTOM = '__custom__';

export function RequestForm({ request, onChange }: RequestFormProps) {
  const id = useId();
  const known = Object.hasOwn(USERS, request.userId);
  const [custom, setCustom] = useState(!known);
  // When the id changes from outside (URL hash, presets) to a known user, leave
  // custom mode. Ids typed into the custom box itself keep the box open.
  const [prevUserId, setPrevUserId] = useState(request.userId);
  const [typedId, setTypedId] = useState<string | undefined>(undefined);
  if (request.userId !== prevUserId) {
    setPrevUserId(request.userId);
    if (custom && known && request.userId !== typedId) setCustom(false);
  }
  const showCustom = custom || !known;
  const [qtyDraft, setQtyDraft] = useState<string | null>(null);
  return (
    <div className="req-form">
      <div className="field">
        <label htmlFor={`${id}-user`}>Customer</label>
        <select
          id={`${id}-user`}
          value={showCustom ? CUSTOM : request.userId}
          onChange={(e) => {
            if (e.target.value === CUSTOM) {
              setCustom(true);
              onChange({ userId: 'u_999' });
            } else {
              setCustom(false);
              onChange({ userId: e.target.value });
            }
          }}
        >
          {Object.entries(USERS).map(([uid, u]) => (
            <option key={uid} value={uid}>
              {uid} · {u.name} ({u.tier})
            </option>
          ))}
          <option value={CUSTOM}>Custom id…</option>
        </select>
      </div>
      {showCustom && (
        <div className="field">
          <label htmlFor={`${id}-uid`}>Custom user id</label>
          <input
            id={`${id}-uid`}
            className="mono"
            value={request.userId}
            maxLength={64}
            spellCheck={false}
            onChange={(e) => {
              setTypedId(e.target.value);
              onChange({ userId: e.target.value });
            }}
          />
        </div>
      )}
      <div className="field-row">
        <div className="field field--grow">
          <label htmlFor={`${id}-sku`}>Product</label>
          <select id={`${id}-sku`} value={request.sku} onChange={(e) => onChange({ sku: e.target.value })}>
            {Object.entries(CATALOG).map(([sku, price]) => (
              <option key={sku} value={sku}>
                {sku.replace('SKU-', '').toLowerCase()} · {formatCents(price)}
              </option>
            ))}
            {!Object.hasOwn(CATALOG, request.sku) && <option value={request.sku}>{request.sku}</option>}
          </select>
        </div>
        <div className="field field--qty">
          <label htmlFor={`${id}-qty`}>Qty</label>
          <input
            id={`${id}-qty`}
            type="number"
            inputMode="numeric"
            min={1}
            max={99}
            // A draft string lets the field be emptied while typing; the order
            // quantity only changes for a whole number ≥ 1 (clamped to 99).
            value={qtyDraft ?? String(request.quantity)}
            onChange={(e) => {
              const v = e.target.value;
              setQtyDraft(v);
              if (/^\d+$/.test(v) && Number(v) >= 1) onChange({ quantity: Number(v) });
            }}
            onBlur={() => setQtyDraft(null)}
          />
        </div>
      </div>
    </div>
  );
}
