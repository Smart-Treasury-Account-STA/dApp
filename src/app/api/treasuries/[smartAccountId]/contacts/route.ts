import { NextResponse } from 'next/server'

import { authorizeDetails } from '@/lib/auth/treasuryDetailsAccess'
import { isContactAddress } from '@/lib/contactFields'
import { deleteContact } from '@/lib/treasuryRegistry/details'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * Removes the name attached to a guardian address. Owner only. Guardian is
 * the only role with names today, so any other `role` is refused.
 */
export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ smartAccountId: string }> }
) {
  const { smartAccountId } = await params
  const access = await authorizeDetails(request, smartAccountId, ['owner'])
  if ('response' in access) return access.response

  const query = new URL(request.url).searchParams
  const address = query.get('address')
  if (query.get('role') !== 'guardian') {
    return NextResponse.json(
      { error: 'Only guardian contacts can be removed.' },
      { status: 400 }
    )
  }
  if (!address || !isContactAddress(address)) {
    return NextResponse.json(
      {
        error:
          'Address must be a Stellar account (G...) or contract (C...) id.',
      },
      { status: 400 }
    )
  }

  const deleted = await deleteContact(smartAccountId, address, 'guardian')
  return NextResponse.json({ deleted })
}
