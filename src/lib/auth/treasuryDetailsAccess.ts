import { NextResponse } from 'next/server'

import { loadTreasurySigners } from '@/lib/auth/treasuryAccess'
import { holdsTreasuryOnChain } from '@/lib/auth/treasuryHolder'
import { readRelayerSessionSubject } from '@/lib/relayer/auth'
import { resolveTreasuryContracts } from '@/lib/treasuryRegistry/resolveContracts'
import { getTreasury } from '@/lib/treasuryRegistry/store'
import type { TreasuryRecord } from '@/lib/treasuryRegistry/types'

export type DetailsRole = 'none-session' | 'owner' | 'signer' | 'forbidden'

/**
 * What a session may do with a treasury's off-chain details. The owner is
 * the registry's creator while they still hold the treasury on chain
 * (`creatorHolds`); one a recovery replaced is no one's signer either.
 * `isSigner` is asked only of someone else. Both are RPC reads: a failed
 * one throws, and is never read as a role.
 */
export async function detailsRole({
  subject,
  ownerAddress,
  isSigner,
  creatorHolds,
}: {
  subject: string | null
  ownerAddress: string
  isSigner: () => Promise<boolean>
  creatorHolds: () => Promise<boolean>
}): Promise<DetailsRole> {
  if (subject === null) return 'none-session'
  if (subject === ownerAddress) {
    return (await creatorHolds()) ? 'owner' : 'forbidden'
  }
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
        // An owner-only route needs no chain for anyone but the creator.
        if (!allow.includes('signer')) return false
        const contracts = await resolveTreasuryContracts(smartAccountId)
        return (await loadTreasurySigners(contracts)).has(subject)
      },
      creatorHolds: async () =>
        holdsTreasuryOnChain(
          await resolveTreasuryContracts(smartAccountId),
          subject
        ),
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
