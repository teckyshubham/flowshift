/**
 * Version adapters: build each upstream's request in its own dialect and
 * normalise its answer into one internal shape. This is the part of a
 * migration that lets the gateway switch v1 → v2 without the client noticing.
 */
import type { Tier, Version } from '../shared/contract.js';
import { ChargeV1, ChargeV2, ReserveV1, ReserveV2, UserV1, UserV2 } from '../shared/shapes.js';

export interface Profile {
  id: string;
  name: string;
  tier: Tier;
}

export interface Reservation {
  reservationId: string;
  /** Cents. */
  unitPrice: number;
}

export interface Payment {
  paymentId: string;
}

// ---------------------------------------------------------------- users

export function parseUser(version: Version, data: unknown, expectedId: string): Profile | undefined {
  if (version === 'legacy') {
    const r = UserV1.safeParse(data);
    if (!r.success || r.data.user_id !== expectedId) return undefined;
    return { id: r.data.user_id, name: r.data.full_name, tier: r.data.loyalty_tier === 'GOLD' ? 'gold' : 'standard' };
  }
  const r = UserV2.safeParse(data);
  if (!r.success || r.data.id !== expectedId) return undefined;
  return { id: r.data.id, name: r.data.name, tier: r.data.tier };
}

// ---------------------------------------------------------------- inventory

export function reserveRequest(version: Version, sku: string, quantity: number, reservationId: string): unknown {
  return version === 'legacy'
    ? { sku_code: sku, qty: quantity, reservation_id: reservationId }
    : { sku, quantity, reservationId };
}

export function parseReservation(version: Version, data: unknown, expectedId: string): Reservation | undefined {
  if (version === 'legacy') {
    const r = ReserveV1.safeParse(data);
    if (!r.success || r.data.reservation_id !== expectedId) return undefined;
    const cents = Number(r.data.unit_price_cents);
    return Number.isSafeInteger(cents) ? { reservationId: r.data.reservation_id, unitPrice: cents } : undefined;
  }
  const r = ReserveV2.safeParse(data);
  if (!r.success || r.data.reservationId !== expectedId) return undefined;
  return { reservationId: r.data.reservationId, unitPrice: r.data.unitPrice.amount };
}

// ---------------------------------------------------------------- payments

export function chargeRequest(version: Version, userId: string, amountCents: number, paymentId: string): unknown {
  return version === 'legacy'
    ? { customer: userId, amount_cents: amountCents, txn_ref: paymentId }
    : { userId, amount: { value: amountCents, currency: 'USD' }, idempotencyKey: paymentId };
}

export function parsePayment(version: Version, data: unknown, expectedId: string): Payment | undefined {
  if (version === 'legacy') {
    const r = ChargeV1.safeParse(data);
    return r.success && r.data.txn_id === expectedId ? { paymentId: r.data.txn_id } : undefined;
  }
  const r = ChargeV2.safeParse(data);
  return r.success && r.data.paymentId === expectedId ? { paymentId: r.data.paymentId } : undefined;
}

// ---------------------------------------------------------------- release

/** Release answers are not used for anything, so any JSON object is accepted. */
export function parseRelease(_version: Version, data: unknown): true | undefined {
  return typeof data === 'object' && data !== null ? true : undefined;
}
