import { NextResponse } from 'next/server'

import { authorizeDetails } from '@/lib/auth/treasuryDetailsAccess'
import { recordChanges } from '@/lib/payments/records'
import { readTxHash, recordFailure } from '@/lib/payments/routeResponses'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Params = { params: Promise<{ smartAccountId: string }> }

/**
 * Records the changes `{ txHash }` made to the treasury's members or
 * security (signers, guardians, rules, pause, freeze, recovery), one row
 * per event. Owner or signer; a guardian's own calls reach Activity
 * through the indexer.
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
    const rows = await recordChanges(access.treasury, txHash)
    return NextResponse.json({ recorded: rows.length })
  } catch (error) {
    return recordFailure(error, 'record the change')
  }
}
