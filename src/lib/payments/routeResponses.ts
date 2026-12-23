import { NextResponse } from 'next/server'

import { isVerificationError } from '@/lib/payments/envelope'
import { OUTCOME_UNKNOWN } from '@/lib/payments/records'
import type { PaymentRecord } from '@/lib/payments/types'

/** Shared by the payment record routes. */

const TX_HASH_PATTERN = /^[0-9a-fA-F]{64}$/

export function badRequest(error: string) {
  return NextResponse.json({ error }, { status: 400 })
}

export function isTxHash(value: unknown): value is string {
  return typeof value === 'string' && TX_HASH_PATTERN.test(value)
}

/** The JSON object a request carries, or null. */
export async function readJsonObject(
  request: Request
): Promise<Record<string, unknown> | null> {
  const body: unknown = await request.json().catch(() => null)
  return typeof body === 'object' && body !== null && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : null
}

/** `{ txHash }`, or the 400 to send. */
export async function readTxHash(
  request: Request
): Promise<string | NextResponse> {
  const body = await readJsonObject(request)
  return isTxHash(body?.txHash)
    ? body.txHash.toLowerCase()
    : badRequest('Send the transaction hash (64 hex characters).')
}

/**
 * A refusal of what the client sent, with its own status, or a failure of
 * the server or the RPC: logged, never sent, since an RPC error can carry
 * a provider key in its URL.
 */
export function recordFailure(error: unknown, action: string) {
  if (isVerificationError(error)) {
    return NextResponse.json({ error: error.message }, { status: error.status })
  }
  console.error(`Could not ${action}.`, error)
  return NextResponse.json(
    { error: `Could not ${action}. Try again.` },
    { status: 502 }
  )
}

export type OrderView = PaymentRecord & {
  /** Plain words for an order the app cannot settle yet, or null. */
  detail: string | null
}

/**
 * An order as `role` may read it: references are the creator's. A pending
 * order whose envelope has expired is one only the chain's events can still
 * settle: its outcome is unknown, and the reader is told so.
 */
export function orderFor(
  order: PaymentRecord,
  role: 'owner' | 'signer',
  now = Date.now()
): OrderView {
  const expired =
    order.status === 'pending' &&
    order.validUntil !== null &&
    Date.parse(order.validUntil) < now
  return {
    ...order,
    reference: role === 'owner' ? order.reference : null,
    detail: expired ? OUTCOME_UNKNOWN : null,
  }
}
