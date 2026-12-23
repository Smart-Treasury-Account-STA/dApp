import { NextResponse } from 'next/server'

import { authorizeDetails } from '@/lib/auth/treasuryDetailsAccess'
import { recordCancellation } from '@/lib/payments/records'
import {
  orderFor,
  readTxHash,
  recordFailure,
} from '@/lib/payments/routeResponses'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Params = { params: Promise<{ smartAccountId: string; paymentId: string }> }

/**
 * Records a schedule's cancellation from `{ txHash }`, once the registry's
 * `cancel` event for its intent is read from that transaction, and blocks
 * its relayer job at once. Owner or signer.
 */
export async function POST(request: Request, { params }: Params) {
  const { smartAccountId, paymentId } = await params
  const access = await authorizeDetails(request, smartAccountId, [
    'owner',
    'signer',
  ])
  if ('response' in access) return access.response

  const txHash = await readTxHash(request)
  if (txHash instanceof NextResponse) return txHash
  try {
    const order = await recordCancellation(access.treasury, paymentId, txHash)
    return NextResponse.json({ order: orderFor(order, access.role) })
  } catch (error) {
    return recordFailure(error, 'record the cancellation')
  }
}
