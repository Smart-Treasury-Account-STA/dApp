import { NextResponse } from 'next/server'

import { STELLAR_CONFIG } from '@/config'
import { holdsTreasuryOnChain } from '@/lib/auth/treasuryHolder'
import { readRelayerSessionSubject } from '@/lib/relayer/auth'
import { getTreasuryNamesByOwner } from '@/lib/treasuryRegistry/details'
import { listTreasuriesByOwner } from '@/lib/treasuryRegistry/store'
import { toContractSet } from '@/lib/treasuryRegistry/types'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * Names of the session's own treasuries, by smart account id. The owner is
 * the session subject, never a query parameter: names are not public, so
 * this cannot be asked about someone else's address. A treasury's name
 * goes to its creator only while they still hold it on chain (a recovery
 * can replace them); one the chain cannot vouch for is left out, logged.
 */
export async function GET(request: Request) {
  const subject = await readRelayerSessionSubject(request)
  if (subject === null) {
    return NextResponse.json(
      { error: 'Sign in with your wallet first.' },
      { status: 401 }
    )
  }
  const [names, records] = await Promise.all([
    getTreasuryNamesByOwner(subject),
    listTreasuriesByOwner(subject),
  ])
  const held = await Promise.all(
    records
      .filter((record) => names[record.smartAccountId] !== undefined)
      .map(async (record) => {
        try {
          const holds = await holdsTreasuryOnChain(
            toContractSet(record, STELLAR_CONFIG.contracts.defaultAsset),
            subject
          )
          return holds ? [record.smartAccountId] : []
        } catch (error) {
          console.error(
            `Could not check that the creator still holds treasury ${record.smartAccountId}.`,
            error
          )
          return []
        }
      })
  )
  return NextResponse.json({
    names: Object.fromEntries(
      held.flat().map((id) => [id, names[id]] as const)
    ),
  })
}
