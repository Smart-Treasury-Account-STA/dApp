import { NextResponse } from 'next/server'

import { errorMessage } from '@/lib/errorMessage'
import { getTreasury } from '@/lib/treasuryRegistry/store'
import { toTreasuryLinks } from '@/lib/treasuryRegistry/types'
import {
  TreasuryCodeError,
  verifyTreasuryCode,
} from '@/lib/treasuryRegistry/verifyCode'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * Opening a treasury re-checks its contract code (review F3), one
 * `getLedgerEntries` call: a row registered before the check existed, or
 * through any gap in it, must not load in the console. A code verdict is a
 * 409 with the reason, which the console shows instead of the treasury; an
 * RPC failure is a 502, so the console fails closed without calling a
 * genuine treasury fake.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ smartAccountId: string }> }
) {
  const { smartAccountId } = await params
  const treasury = await getTreasury(smartAccountId)
  if (!treasury) {
    return NextResponse.json({ error: 'Treasury not found.' }, { status: 404 })
  }

  try {
    await verifyTreasuryCode(toTreasuryLinks(treasury))
  } catch (error) {
    if (error instanceof TreasuryCodeError) {
      return NextResponse.json({ error: error.message }, { status: 409 })
    }
    const message = errorMessage(error)
    return NextResponse.json(
      {
        error: `This treasury's contract code could not be checked right now, so it was not opened: ${message}`,
      },
      { status: 502 }
    )
  }

  return NextResponse.json({ treasury })
}
