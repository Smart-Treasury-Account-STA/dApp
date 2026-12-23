import { NextResponse } from 'next/server'

import { authorizeDetails } from '@/lib/auth/treasuryDetailsAccess'
import { recordIntentCancellation } from '@/lib/payments/records'
import {
  badRequest,
  orderFor,
  readTxHash,
  recordFailure,
} from '@/lib/payments/routeResponses'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Params = { params: Promise<{ smartAccountId: string; intentId: string }> }

const INTENT_ID_PATTERN = /^(0x)?[0-9a-fA-F]{64}$/

/**
 * Records a schedule's cancellation from its intent id and `{ txHash }`,
 * for a caller that knows the schedule only from the chain (Revoke all):
 * the order is found by its intent, however old, once the registry's
 * `cancel` event for that intent of this treasury is read from the
 * transaction; its relayer job is blocked at once. Owner or signer.
 */
export async function POST(request: Request, { params }: Params) {
  const { smartAccountId, intentId } = await params
  const access = await authorizeDetails(request, smartAccountId, [
    'owner',
    'signer',
  ])
  if ('response' in access) return access.response

  if (!INTENT_ID_PATTERN.test(intentId)) {
    return badRequest('Send the intent id (64 hex characters).')
  }
  const txHash = await readTxHash(request)
  if (txHash instanceof NextResponse) return txHash
  try {
    const order = await recordIntentCancellation(
      access.treasury,
      intentId,
      txHash
    )
    return NextResponse.json({ order: orderFor(order, access.role) })
  } catch (error) {
    return recordFailure(error, 'record the cancellation')
  }
}
