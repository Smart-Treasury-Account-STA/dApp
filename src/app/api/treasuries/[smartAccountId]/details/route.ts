import { NextResponse } from 'next/server'

import { authorizeDetails } from '@/lib/auth/treasuryDetailsAccess'
import { isContactAddress, normalizeDisplayName } from '@/lib/contactFields'
import { MAX_GUARDIANS } from '@/lib/guardians'
import {
  getTreasuryName,
  listContacts,
  setTreasuryName,
  upsertContacts,
} from '@/lib/treasuryRegistry/details'
import type { ContactInput } from '@/lib/treasuryRegistry/types'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Params = { params: Promise<{ smartAccountId: string }> }

function badRequest(error: string) {
  return NextResponse.json({ error }, { status: 400 })
}

/**
 * The treasury's off-chain name, and the names attached to its addresses.
 * Never public: the owner and the treasury's signers read the name, the
 * owner alone reads the contacts (an empty list for a signer).
 */
export async function GET(request: Request, { params }: Params) {
  const { smartAccountId } = await params
  const access = await authorizeDetails(request, smartAccountId, [
    'owner',
    'signer',
  ])
  if ('response' in access) return access.response

  const [name, contacts] = await Promise.all([
    getTreasuryName(smartAccountId),
    access.role === 'owner' ? listContacts(smartAccountId) : [],
  ])
  return NextResponse.json({ name, contacts })
}

/**
 * Sets the name and/or upserts guardian names. Owner only. Removing a
 * contact is the separate DELETE route; this never deletes. Guardians that
 * would leave the treasury with more than `MAX_GUARDIANS` stored names are
 * refused, and the name is then left as it was.
 */
export async function PUT(request: Request, { params }: Params) {
  const { smartAccountId } = await params
  const access = await authorizeDetails(request, smartAccountId, ['owner'])
  if ('response' in access) return access.response

  const body = (await request.json().catch(() => null)) as {
    name?: unknown
    guardians?: unknown
  } | null
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    return badRequest('Send a JSON object.')
  }
  const { name, guardians } = body
  if (name === undefined && guardians === undefined) {
    return badRequest('Send a name, guardians, or both.')
  }
  let treasuryName: string | undefined
  if (name !== undefined) {
    if (typeof name !== 'string') return badRequest('Name must be text.')
    try {
      treasuryName = normalizeDisplayName(name)
    } catch (error) {
      return badRequest((error as Error).message)
    }
  }

  const contacts: ContactInput[] = []
  if (guardians !== undefined) {
    if (!Array.isArray(guardians)) {
      return badRequest('Guardians must be a list.')
    }
    if (guardians.length > MAX_GUARDIANS) {
      return badRequest(`At most ${MAX_GUARDIANS} guardians.`)
    }
    for (const entry of guardians as Array<Record<string, unknown> | null>) {
      if (
        !entry ||
        typeof entry.address !== 'string' ||
        typeof entry.name !== 'string'
      ) {
        return badRequest('Each guardian needs an address and a name.')
      }
      if (!isContactAddress(entry.address)) {
        return badRequest(
          'Address must be a Stellar account (G...) or contract (C...) id.'
        )
      }
      let guardianName: string
      try {
        guardianName = normalizeDisplayName(entry.name)
      } catch (error) {
        return badRequest((error as Error).message)
      }
      contacts.push({
        address: entry.address,
        role: 'guardian',
        name: guardianName,
      })
    }
  }

  try {
    // The guardians first: they are the write that can be refused, and a
    // refusal must not leave the name changed.
    const outcome = await upsertContacts(smartAccountId, contacts)
    if (outcome === 'guardian-limit') {
      return badRequest(`At most ${MAX_GUARDIANS} guardians.`)
    }
    if (treasuryName !== undefined) {
      await setTreasuryName(smartAccountId, treasuryName)
    }
  } catch (error) {
    // Everything was validated above, so a throw here is the server's fault.
    console.error('Could not save the treasury details.', error)
    return NextResponse.json(
      { error: 'Could not save the treasury details.' },
      { status: 500 }
    )
  }
  return NextResponse.json({ ok: true })
}
