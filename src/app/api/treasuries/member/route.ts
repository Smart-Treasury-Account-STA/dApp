import { NextResponse } from 'next/server'

import { readRelayerSessionSubject } from '@/lib/relayer/auth'
import { listTreasuriesByContact } from '@/lib/treasuryRegistry/details'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * The treasuries whose creator named the session's wallet a guardian or a
 * signer: registry records, no names. The address is the session subject,
 * never a query parameter: the contacts are the creator's own list, so it
 * cannot be asked about someone else's address. The client confirms each
 * treasury on chain before it lists it.
 */
export async function GET(request: Request) {
  const subject = await readRelayerSessionSubject(request)
  if (subject === null) {
    return NextResponse.json(
      { error: 'Sign in with your wallet first.' },
      { status: 401 }
    )
  }
  try {
    return NextResponse.json({
      treasuries: await listTreasuriesByContact(subject),
    })
  } catch (error) {
    console.error('Could not list the treasuries by contact.', error)
    return NextResponse.json(
      { error: 'Could not load the treasuries you sign for or protect.' },
      { status: 500 }
    )
  }
}
