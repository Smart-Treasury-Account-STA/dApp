import {
  retryAfterMs,
  upcomingNotReady,
} from '@/features/records/upcoming-retry'
import { apiUrl } from '@/lib/basePath'
import type { CalendarPlan } from '@/lib/calendarSchedule'
import type { QueueOutcome } from '@/lib/payments/records'
import type { OrderView } from '@/lib/payments/routeResponses'
import type { ActivityListing } from '@/lib/payments/store'
import type { UpcomingView } from '@/lib/payments/upcoming'

/**
 * The payment record routes, from the browser. Every route verifies what
 * it is sent against the chain; the client only says which transaction,
 * plus the creator's reference and the calendar plan.
 *
 * A record POST never throws: it runs beside a chain write that already
 * happened, and a refused or lost record must not turn that write into an
 * error. Reads throw, so a query keeps its last good data.
 */

export type RecordResult<T> =
  { ok: true; data: T } | { ok: false; status: number; error: string }

export type RecordedOrderResponse = { order: OrderView; queue: QueueOutcome }

type OrderExtras = {
  reference?: string | null
  plan?: CalendarPlan | null
}

function base(smartAccountId: string) {
  return `/api/treasuries/${encodeURIComponent(smartAccountId)}` as const
}

async function readError(response: Response, fallback: string) {
  const payload = (await response.json().catch(() => null)) as {
    error?: unknown
  } | null
  return typeof payload?.error === 'string' ? payload.error : fallback
}

async function post<T>(
  path: `/${string}`,
  body: Record<string, unknown>
): Promise<RecordResult<T>> {
  let response: Response
  try {
    response = await fetch(apiUrl(path), {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  } catch {
    return { ok: false, status: 0, error: 'Could not reach the server.' }
  }
  if (!response.ok) {
    return {
      ok: false,
      status: response.status,
      error: await readError(response, 'The record was refused.'),
    }
  }
  return { ok: true, data: (await response.json()) as T }
}

function read(path: `/${string}`) {
  return fetch(apiUrl(path), { credentials: 'same-origin', cache: 'no-store' })
}

async function get<T>(path: `/${string}`, fallback: string): Promise<T> {
  const response = await read(path)
  if (!response.ok) throw new Error(await readError(response, fallback))
  return (await response.json()) as T
}

/** Drops the optional fields that are not set: the route refuses an empty
 * reference, and only the creator may send one at all. */
function extras({ reference, plan }: OrderExtras) {
  return {
    ...(reference ? { reference } : {}),
    ...(plan ? { plan } : {}),
  }
}

/** Records an order the wallet has just signed, before it is submitted. */
export function postSignedOrder(
  smartAccountId: string,
  { signedEnvelopeXdr, ...rest }: { signedEnvelopeXdr: string } & OrderExtras
) {
  return post<RecordedOrderResponse>(`${base(smartAccountId)}/payments`, {
    signedEnvelopeXdr,
    ...extras(rest),
  })
}

/** Records an order from its landed transaction; a schedule is queued
 * with the relayer in the same request. */
export function postLandedOrder(
  smartAccountId: string,
  { txHash, ...rest }: { txHash: string } & OrderExtras
) {
  return post<RecordedOrderResponse>(`${base(smartAccountId)}/payments`, {
    txHash,
    ...extras(rest),
  })
}

export function postCancellation(
  smartAccountId: string,
  paymentId: string,
  txHash: string
) {
  return post<{ order: OrderView }>(
    `${base(smartAccountId)}/payments/${encodeURIComponent(paymentId)}/cancel`,
    { txHash }
  )
}

/** A cancellation known only by its intent (Revoke all): the server finds
 * the order, however old, once the transaction proves the cancel. */
export function postIntentCancellation(
  smartAccountId: string,
  intentId: string,
  txHash: string
) {
  return post<{ order: OrderView }>(
    `${base(smartAccountId)}/intents/${encodeURIComponent(intentId)}/cancel`,
    { txHash }
  )
}

export function postDeposit(smartAccountId: string, txHash: string) {
  return post<{ recorded: number }>(`${base(smartAccountId)}/deposits`, {
    txHash,
  })
}

export function postChanges(smartAccountId: string, txHash: string) {
  return post<{ recorded: number }>(`${base(smartAccountId)}/changes`, {
    txHash,
  })
}

/** Throws `UpcomingNotReady` while the route is still reading the chain
 * (503): the query retries it after `Retry-After`, never as an error. */
export async function fetchUpcoming(smartAccountId: string) {
  const response = await read(`${base(smartAccountId)}/upcoming`)
  if (response.status === 503) {
    throw upcomingNotReady(retryAfterMs(response.headers.get('Retry-After')))
  }
  if (!response.ok) {
    throw new Error(
      await readError(response, 'Could not load the upcoming payments.')
    )
  }
  return (await response.json()) as UpcomingView
}

export type ActivityFilter = 'all' | 'payments' | 'deposits' | 'changes'

export const ACTIVITY_PAGE_SIZE = 50

export type ActivityPage = {
  items: ActivityListing[]
  nextBefore: { occurredAt: string; id: string } | null
}

export function fetchActivity(
  smartAccountId: string,
  {
    filter,
    before,
  }: {
    filter: ActivityFilter
    before?: { occurredAt: string; id: string } | null
  }
) {
  const query = new URLSearchParams({
    filter,
    limit: String(ACTIVITY_PAGE_SIZE),
  })
  if (before) {
    query.set('beforeAt', before.occurredAt)
    query.set('beforeId', before.id)
  }
  return get<ActivityPage>(
    `${base(smartAccountId)}/activity?${query.toString()}`,
    'Could not load the activity.'
  )
}
