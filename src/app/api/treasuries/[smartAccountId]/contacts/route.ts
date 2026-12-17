import { NextResponse } from 'next/server'

import { authorizeDetails } from '@/lib/auth/treasuryDetailsAccess'
import { isContactAddress, normalizeDisplayName } from '@/lib/contactFields'
import {
  deleteContact,
  replaceGuardianContact,
} from '@/lib/treasuryRegistry/details'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Params = { params: Promise<{ smartAccountId: string }> }

const INVALID_ADDRESS =
  'Address must be a Stellar account (G...) or contract (C...) id.'

function badRequest(error: string) {
  return NextResponse.json({ error }, { status: 400 })
}

/** The guardian contact a request names in its query, or the 400 to send. */
function guardianAddress(request: Request): string | NextResponse {
  const query = new URL(request.url).searchParams
  const address = query.get('address')
  if (query.get('role') !== 'guardian') {
    return badRequest('Only guardian contacts can be changed.')
  }
  if (!address || !isContactAddress(address)) {
    return badRequest(INVALID_ADDRESS)
  }
  return address
}

/**
 * Removes the name attached to a guardian address. Owner only. Guardian is
 * the only role with names today, so any other `role` is refused.
 */
export async function DELETE(request: Request, { params }: Params) {
  const { smartAccountId } = await params
  const access = await authorizeDetails(request, smartAccountId, ['owner'])
  if ('response' in access) return access.response

  const address = guardianAddress(request)
  if (typeof address !== 'string') return address

  const deleted = await deleteContact(smartAccountId, address, 'guardian')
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
