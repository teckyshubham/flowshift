/**
 * Validation of the order request body. Shared so that the gateway and the
 * oracle agree on which inputs are rejected with 400 INVALID_REQUEST.
 */
import { z } from 'zod';
import type { OrderRequest } from './contract.js';

export const OrderRequestSchema = z.object({
  userId: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9_-]+$/, 'userId may only contain letters, digits, "_" and "-"'),
  sku: z.string().min(1).max(64),
  quantity: z.number().int().min(1).max(99),
});

export type Parsed<T> = { ok: true; value: T } | { ok: false; message: string };

export function parseOrderRequest(data: unknown): Parsed<OrderRequest> {
  const r = OrderRequestSchema.safeParse(data);
  if (r.success) return { ok: true, value: r.data };
  const issue = r.error.issues[0];
  const where = issue && issue.path.length > 0 ? `${issue.path.join('.')}: ` : '';
  return { ok: false, message: `Invalid order request. ${where}${issue?.message ?? 'bad input'}` };
}
