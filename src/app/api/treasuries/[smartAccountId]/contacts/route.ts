import { NextResponse } from 'next/server'

import { authorizeDetails } from '@/lib/auth/treasuryDetailsAccess'
import {
  CONTACT_LIMITS,
  isContactAddress,
  isContactRole,
  normalizeDisplayName,
} from '@/lib/contactFields'
import {
  deleteContact,
  replaceGuardianContact,
  upsertContacts,
} from '@/lib/treasuryRegistry/details'
import type { ContactRole } from '@/lib/treasuryRegistry/types'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Params = { params: Promise<{ smartAccountId: string }> }

const INVALID_ADDRESS =
  'Address must be a Stellar account (G...) or contract (C...) id.'

function badRequest(error: string) {
  return NextResponse.json({ error }, { status: 400 })
}

const ROLE_PLURAL: Record<ContactRole, string> = {
  guardian: 'guardians',
  signer: 'signers',
  beneficiary: 'beneficiaries',
}

/** The contact a request names in its query, or the 400 to send. */
function contactKey(
  request: Request
): { address: string; role: ContactRole } | NextResponse {
  const query = new URL(request.url).searchParams
  const address = query.get('address')
  const role = query.get('role')
  if (!isContactRole(role)) {
    return badRequest('Role must be guardian, signer or beneficiary.')
  }
  if (!address || !isContactAddress(address)) {
    return badRequest(INVALID_ADDRESS)
  }
  return { address, role }
}

/** The guardian contact a request names in its query, or the 400 to send. */
function guardianAddress(request: Request): string | NextResponse {
  const key = contactKey(request)
  if (key instanceof NextResponse) return key
  if (key.role !== 'guardian') {
    return badRequest('Only guardian contacts can be replaced.')
  }
  return key.address
}

/**
 * Names one address of the treasury, as a guardian, a signer or a
 * beneficiary: stores the name, or renames the contact already there. Owner
 * only. Refused when the treasury already keeps `CONTACT_LIMITS[role]` names
 * of that role under other addresses.
 *
 * A name is not a right: whether the address is a guardian, a signer or an
 * allowed recipient is read from the chain, never from this table.
 */
export async function PUT(request: Request, { params }: Params) {
  const { smartAccountId } = await params
  const access = await authorizeDetails(request, smartAccountId, ['owner'])
  if ('response' in access) return access.response

  const body = (await request.json().catch(() => null)) as {
    address?: unknown
    name?: unknown
    role?: unknown
  } | null
  if (
    body === null ||
    typeof body.address !== 'string' ||
    typeof body.name !== 'string'
  ) {
    return badRequest('Send an address, a name and a role.')
  }
  if (!isContactRole(body.role)) {
    return badRequest('Role must be guardian, signer or beneficiary.')
  }
  if (!isContactAddress(body.address)) return badRequest(INVALID_ADDRESS)
  let name: string
  try {
    name = normalizeDisplayName(body.name)
  } catch (error) {
    return badRequest((error as Error).message)
  }

  try {
    const outcome = await upsertContacts(smartAccountId, [
      { address: body.address, name, role: body.role },
    ])
    if (outcome === 'limit') {
      return badRequest(
        `At most ${CONTACT_LIMITS[body.role]} ${ROLE_PLURAL[body.role]}.`
      )
    }
  } catch (error) {
    // Everything was validated above, so a throw here is the server's fault.
    console.error('Could not save the contact name.', error)
    return NextResponse.json(
      { error: 'Could not save the name.' },
      { status: 500 }
    )
  }
  return NextResponse.json({ ok: true })
}

/**
 * Removes the name attached to an address for one role. Owner only. It
 * changes nothing on chain: removing a guardian, a signer or a beneficiary
 * is a signed write, and this only forgets what the address was called.
 */
export async function DELETE(request: Request, { params }: Params) {
  const { smartAccountId } = await params
  const access = await authorizeDetails(request, smartAccountId, ['owner'])
  if ('response' in access) return access.response

  const key = contactKey(request)
  if (key instanceof NextResponse) return key

  const deleted = await deleteContact(smartAccountId, key.address, key.role)
  return NextResponse.json({ deleted })
}

/**
 * Moves the guardian contact named in the query to the address and name in
 * the body. Owner only. One write, so replacing a guardian never needs a
 * fourth stored name and never loses the old one on a failure. 409 when
 * the old address is not a stored guardian or the new one already is.
 */
export async function PATCH(request: Request, { params }: Params) {
  const { smartAccountId } = await params
  const access = await authorizeDetails(request, smartAccountId, ['owner'])
  if ('response' in access) return access.response

  const oldAddress = guardianAddress(request)
  if (typeof oldAddress !== 'string') return oldAddress

  const body = (await request.json().catch(() => null)) as {
    address?: unknown
    name?: unknown
  } | null
  if (
    body === null ||
    typeof body.address !== 'string' ||
    typeof body.name !== 'string'
  ) {
    return badRequest('Send the new address and name.')
  }
  if (!isContactAddress(body.address)) return badRequest(INVALID_ADDRESS)
  let name: string
  try {
    name = normalizeDisplayName(body.name)
  } catch (error) {
    return badRequest((error as Error).message)
  }

  let replaced: boolean
  try {
    replaced = await replaceGuardianContact(smartAccountId, oldAddress, {
      address: body.address,
      name,
    })
  } catch (error) {
    // Everything was validated above, so a throw here is the server's fault.
    console.error('Could not replace the guardian name.', error)
    return NextResponse.json(
      { error: 'Could not replace the guardian name.' },
      { status: 500 }
    )
  }
  if (!replaced) {
    return NextResponse.json(
      { error: 'The guardian names changed. Reload and try again.' },
      { status: 409 }
    )
  }
  return NextResponse.json({ ok: true })
}
