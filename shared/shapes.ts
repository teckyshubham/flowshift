/**
 * Payload shapes of the dummy upstreams. Legacy (v1) and new (v2) speak
 * different dialects on purpose: the gateway's adapters normalise both, which
 * is the core job of a real migration.
 */
import { z } from 'zod';
import type { ServiceName, Version } from './contract.js';

// users ------------------------------------------------------------
export const UserV1 = z.object({
  user_id: z.string(),
  full_name: z.string(),
  loyalty_tier: z.enum(['GOLD', 'STANDARD']),
});
export const UserV2 = z.object({
  id: z.string(),
  name: z.string(),
  tier: z.enum(['gold', 'standard']),
});

// inventory reserve -------------------------------------------------
export const ReserveRequestV1 = z.object({ sku_code: z.string(), qty: z.number().int().positive(), reservation_id: z.string() });
export const ReserveRequestV2 = z.object({ sku: z.string(), quantity: z.number().int().positive(), reservationId: z.string() });
export const ReserveV1 = z.object({
  reservation_id: z.string(),
  /** Legacy sends cents as a string. */
  unit_price_cents: z.string().regex(/^\d+$/),
});
export const ReserveV2 = z.object({
  reservationId: z.string(),
  unitPrice: z.object({ amount: z.number().int().nonnegative(), currency: z.literal('USD') }),
});

// payments charge ---------------------------------------------------
export const ChargeRequestV1 = z.object({ customer: z.string(), amount_cents: z.number().int().nonnegative(), txn_ref: z.string() });
export const ChargeRequestV2 = z.object({
  userId: z.string(),
  amount: z.object({ value: z.number().int().nonnegative(), currency: z.literal('USD') }),
  idempotencyKey: z.string(),
});
export const ChargeV1 = z.object({ txn_id: z.string(), state: z.literal('CAPTURED') });
export const ChargeV2 = z.object({ paymentId: z.string(), status: z.literal('succeeded') });

/** Example success bodies, for display in the UI. */
export const UPSTREAM_EXAMPLES: Record<ServiceName, Record<Version, unknown>> = {
  users: {
    legacy: { user_id: 'u_100', full_name: 'Asha Rao', loyalty_tier: 'GOLD' },
    new: { id: 'u_100', name: 'Asha Rao', tier: 'gold' },
  },
  inventory: {
    legacy: { reservation_id: 'res_1a2b3c4d', unit_price_cents: '4999' },
    new: { reservationId: 'res_1a2b3c4d', unitPrice: { amount: 4999, currency: 'USD' } },
  },
  payments: {
    legacy: { txn_id: 'pay_9f8e7d6c', state: 'CAPTURED' },
    new: { paymentId: 'pay_9f8e7d6c', status: 'succeeded' },
  },
};

/** The body an upstream sends for the `malformed` fault (200 OK, but unusable). */
export const MALFORMED_BODY = { ok: true, data: '<html>maintenance</html>' };
