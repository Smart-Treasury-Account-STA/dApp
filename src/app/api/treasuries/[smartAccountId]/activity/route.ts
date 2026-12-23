import { NextResponse } from 'next/server'

import { authorizeDetails } from '@/lib/auth/treasuryDetailsAccess'
import { settlePendingOrders } from '@/lib/payments/records'
import { badRequest, recordFailure } from '@/lib/payments/routeResponses'
import { listActivity } from '@/lib/payments/store'
import type { ActivityKind } from '@/lib/payments/types'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Params = { params: Promise<{ smartAccountId: string }> }

const FILTERS: Record<string, readonly ActivityKind[] | undefined> = {
  all: undefined,
  payments: ['payment', 'cancellation'],
  deposits: ['deposit'],
  changes: ['change'],
}
const DEFAULT_LIMIT = 50
const MAX_LIMIT = 100
const SETTLE_ON_READ = 5

/**
 * The treasury's activity, newest first: payments, deposits, cancellations
 * and changes. The creator only, as contact names are (user, 2026-12-21).
 *
 * `filter` is all, payments, deposits or changes. Pages follow
 * `nextBefore`: pass its `occurredAt` and `id` back as `beforeAt` and
 * `beforeId`.
 */
export async function GET(request: Request, { params }: Params) {
  const { smartAccountId } = await params
  const access = await authorizeDetails(request, smartAccountId, ['owner'])
  if ('response' in access) return access.response

  const query = new URL(request.url).searchParams
  const filter = query.get('filter') ?? 'all'
  if (!Object.hasOwn(FILTERS, filter)) {
    return badRequest('Filter must be all, payments, deposits or changes.')
  }
  const limit = Number(query.get('limit') ?? DEFAULT_LIMIT)
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    return badRequest(`Limit must be 1 to ${MAX_LIMIT}.`)
  }
  const beforeAt = query.get('beforeAt')
  const beforeId = query.get('beforeId')
  if ((beforeAt === null) !== (beforeId === null)) {
    return badRequest('Send both beforeAt and beforeId, or neither.')
  }
  if (beforeAt !== null && Number.isNaN(Date.parse(beforeAt))) {
    return badRequest('beforeAt must be a date.')
  }
  if (beforeId !== null && !/^[0-9a-f-]{36}$/i.test(beforeId)) {
    return badRequest('beforeId must be a row id.')
  }

  try {
    await settlePendingOrders(access.treasury, SETTLE_ON_READ)
    const items = await listActivity(smartAccountId, {
      limit,
      kinds: FILTERS[filter],
      before:
        beforeAt !== null && beforeId !== null
          ? { occurredAt: beforeAt, id: beforeId }
          : undefined,
    })
    const last = items.at(-1)
    return NextResponse.json({
      items,
      nextBefore:
        items.length === limit && last
          ? { occurredAt: last.occurredAt, id: last.id }
          : null,
    })
  } catch (error) {
    return recordFailure(error, 'load the activity')
  }
}
