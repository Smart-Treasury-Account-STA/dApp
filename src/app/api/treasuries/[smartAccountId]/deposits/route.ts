import { NextResponse } from 'next/server'

import { authorizeDetails } from '@/lib/auth/treasuryDetailsAccess'
import { recordDeposit } from '@/lib/payments/records'
import { readTxHash, recordFailure } from '@/lib/payments/routeResponses'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Params = { params: Promise<{ smartAccountId: string }> }

/**
 * Records the deposits `{ txHash }` made into the treasury, read from its
 * SAC `transfer` events. Owner or signer. The indexer finds deposits from
 * any wallet anyway; this makes the row appear at once.
 */
export async function POST(request: Request, { params }: Params) {
  const { smartAccountId } = await params
  const access = await authorizeDetails(request, smartAccountId, [
    'owner',
    'signer',
  ])
  if ('response' in access) return access.response

  const txHash = await readTxHash(request)
  if (txHash instanceof NextResponse) return txHash
  try {
    const rows = await recordDeposit(access.treasury, txHash)
    return NextResponse.json({ recorded: rows.length })
  } catch (error) {
    return recordFailure(error, 'record the deposit')
  }
}
