import { NextResponse } from 'next/server'

import { readRelayerSessionSubject } from '@/lib/relayer/auth'
import { getTreasuryNamesByOwner } from '@/lib/treasuryRegistry/details'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * Names of the session's own treasuries, by smart account id. The owner is
 * the session subject, never a query parameter: names are not public, so
 * this cannot be asked about someone else's address.
 */
export async function GET(request: Request) {
  const subject = await readRelayerSessionSubject(request)
  if (subject === null) {
    return NextResponse.json(
      { error: 'Sign in with your wallet first.' },
      { status: 401 }
    )
  }
  return NextResponse.json({ names: await getTreasuryNamesByOwner(subject) })
}
