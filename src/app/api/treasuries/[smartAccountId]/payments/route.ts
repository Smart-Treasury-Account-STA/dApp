import { NextResponse } from 'next/server'

import { authorizeDetails } from '@/lib/auth/treasuryDetailsAccess'
import type { CalendarPlan } from '@/lib/calendarSchedule'
import { normalizeDisplayName } from '@/lib/contactFields'
import {
  recordConfirmedOrder,
  recordSignedOrder,
  settlePendingOrders,
} from '@/lib/payments/records'
import {
  badRequest,
  isTxHash,
  orderFor,
  readJsonObject,
  recordFailure,
} from '@/lib/payments/routeResponses'
import { listOrders } from '@/lib/payments/store'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Params = { params: Promise<{ smartAccountId: string }> }

/** Pending orders settled before a read, oldest first. */
const SETTLE_ON_READ = 5
const LIST_LIMIT = 50

const FREQUENCIES = ['once', 'weekly', 'monthly'] as const

/** A calendar plan as the client sends it; dates are checked later. */
function readPlan(value: unknown): CalendarPlan | null | 'invalid' {
  if (value === undefined || value === null) return null
  if (typeof value !== 'object') return 'invalid'
  const plan = value as Record<string, unknown>
  const frequency = FREQUENCIES.find((known) => known === plan.frequency)
  const endDate = plan.endDate ?? null
  if (
    frequency === undefined ||
    typeof plan.firstDate !== 'string' ||
    (endDate !== null && typeof endDate !== 'string')
  ) {
    return 'invalid'
  }
  return { frequency, firstDate: plan.firstDate, endDate }
}

/**
 * Records a payment the session's wallet signed (`signedEnvelopeXdr`,
 * before submission) or that landed (`txHash`). Owner or signer: anyone who
 * can pay can record. Nothing in the order comes from the client but the
 * reference and the calendar plan; the reference is the creator's to set.
 */
export async function POST(request: Request, { params }: Params) {
  const { smartAccountId } = await params
  const access = await authorizeDetails(request, smartAccountId, [
    'owner',
    'signer',
  ])
  if ('response' in access) return access.response
  const { treasury, role, subject } = access

  const body = await readJsonObject(request)
  const envelope = body?.signedEnvelopeXdr
  const txHash = body?.txHash
  if (
    body === null ||
    (typeof envelope === 'string') === isTxHash(txHash) ||
    (envelope !== undefined && typeof envelope !== 'string')
  ) {
    return badRequest(
      'Send either the signed envelope or the transaction hash.'
    )
  }

  let reference: string | null = null
  if (body.reference !== undefined && body.reference !== null) {
    if (role !== 'owner') {
      return NextResponse.json(
        { error: 'Only the treasury creator can set a reference.' },
        { status: 403 }
      )
    }
    if (typeof body.reference !== 'string') {
      return badRequest('Reference must be 1 to 64 characters.')
    }
    try {
      reference = normalizeDisplayName(body.reference)
    } catch {
      return badRequest('Reference must be 1 to 64 characters.')
    }
  }
  const plan = readPlan(body.plan)
  if (plan === 'invalid') {
    return badRequest(
      'A plan needs its frequency (once, weekly or monthly), its first date and, when recurring, its end date.'
    )
  }

  // authorizeDetails has just found the session holding the treasury on
  // chain, as its creator or a signer: no second read.
  const author = {
    address: role === 'owner' ? treasury.ownerAddress : subject,
    heldOnChain: true,
  }
  try {
    const recorded =
      typeof envelope === 'string'
        ? await recordSignedOrder(treasury, envelope, author, {
            reference,
            plan,
          })
        : await recordConfirmedOrder(
            treasury,
            String(txHash).toLowerCase(),
            author,
            {
              reference,
              plan,
            }
          )
    return NextResponse.json({
      order: orderFor(recorded.order, role),
      queue: recorded.queue,
    })
  } catch (error) {
    return recordFailure(error, 'record the payment')
  }
}

/** The treasury's orders, newest first. Owner or signer; references are
 * the creator's. Pending ones are settled first. */
export async function GET(request: Request, { params }: Params) {
  const { smartAccountId } = await params
  const access = await authorizeDetails(request, smartAccountId, [
    'owner',
    'signer',
  ])
  if ('response' in access) return access.response
  const { treasury, role } = access

  try {
    await settlePendingOrders(treasury, SETTLE_ON_READ)
    const orders = await listOrders(smartAccountId, LIST_LIMIT)
    return NextResponse.json({
      orders: orders.map((order) => orderFor(order, role)),
    })
  } catch (error) {
    return recordFailure(error, 'load the payments')
  }
}
