import { NextResponse } from 'next/server'

import { loadTreasurySigners } from '@/lib/auth/treasuryAccess'
import { readRelayerSessionSubject } from '@/lib/relayer/auth'
import { resolveTreasuryContracts } from '@/lib/treasuryRegistry/resolveContracts'
import { getTreasury } from '@/lib/treasuryRegistry/store'
import type { TreasuryRecord } from '@/lib/treasuryRegistry/types'

export type DetailsRole = 'none-session' | 'owner' | 'signer' | 'forbidden'

/**
 * What a session may do with a treasury's off-chain details. The owner is
 * decided from the registry row alone; `isSigner` (an RPC read) is only
 * asked for someone else who does hold a session.
 */
export async function detailsRole({
  subject,
  ownerAddress,
  isSigner,
}: {
  subject: string | null
  ownerAddress: string
  isSigner: () => Promise<boolean>
}): Promise<DetailsRole> {
  if (subject === null) return 'none-session'
  if (subject === ownerAddress) return 'owner'
  return (await isSigner()) ? 'signer' : 'forbidden'
}

type Allowed = {
  treasury: TreasuryRecord
  role: 'owner' | 'signer'
  /** The session's address, read once for the route. */
  subject: string
}

/**
 * Shared by the details routes: session first (401), then the treasury
 * (404), then the role (403). `allow` lists the roles the route accepts. A
 * failed signer lookup is a 502, never read as "signer" or "no signers".
 */
export async function authorizeDetails(
  request: Request,
  smartAccountId: string,
  allow: ReadonlyArray<'owner' | 'signer'>
): Promise<Allowed | { response: NextResponse }> {
  const subject = await readRelayerSessionSubject(request)
  if (subject === null) {
    return {
      response: NextResponse.json(
        { error: 'Sign in with your wallet first.' },
        { status: 401 }
      ),
    }
  }

  const treasury = await getTreasury(smartAccountId)
  if (!treasury) {
    return {
      response: NextResponse.json(
        { error: 'Treasury not found.' },
        { status: 404 }
      ),
    }
  }

  let role: DetailsRole
  try {
    role = await detailsRole({
      subject,
      ownerAddress: treasury.ownerAddress,
      isSigner: async () => {
        // An owner-only route never needs the chain: a non-owner is refused.
        if (!allow.includes('signer')) return false
        const contracts = await resolveTreasuryContracts(smartAccountId)
        return (await loadTreasurySigners(contracts)).has(subject)
      },
    })
  } catch (error) {
    // The cause can carry an RPC URL with a provider key: log, don't send.
    console.error('Could not check access to the treasury.', error)
    return {
      response: NextResponse.json(
        { error: 'Could not check access to this treasury. Try again.' },
        { status: 502 }
      ),
    }
  }

  if (role === 'owner' || role === 'signer') {
    if (allow.includes(role)) return { treasury, role, subject }
  }
  return {
    response: NextResponse.json(
      { error: 'You are not allowed to use this treasury.' },
      { status: 403 }
    ),
  }
}
