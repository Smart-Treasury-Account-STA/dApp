import { NextResponse } from 'next/server'

import { StrKey } from '@stellar/stellar-sdk'

import { STELLAR_CONFIG } from '@/config'
import { CHALLENGE_TTL_SECONDS, issueChallenge } from '@/lib/auth/challenge'
import { readSignInHost } from '@/lib/auth/signInHost'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * Hands out a short-lived sign-in message for a wallet to sign, proving it
 * holds the key for the address it claims.
 *
 * `challenge` is the text the wallet shows and signs: it names this
 * deployment's sign-in host (`AUTH_ALLOWED_HOSTS`, never the request's), the
 * address, and this deployment's network, so the person can check each
 * against what they see. `mac` is this server's proof it wrote that text;
 * the console sends both back to `POST /api/relayer/session` and only
 * `challenge` is signed.
 *
 * Unauthenticated on purpose: it is the first half of authentication, and it
 * gives away nothing. A challenge is worthless without the signature, and it
 * is bound to the address asked for -- requesting one for someone else's
 * address produces a string only that address can turn into a session.
 *
 * `RELAYER_ADMIN_TOKEN` keys the MAC. It is not being used as an operator
 * credential here, only as the server secret this deployment already has;
 * rotating it invalidates outstanding challenges, which live two minutes.
 */
export async function POST(request: Request) {
  const secret = process.env.RELAYER_ADMIN_TOKEN
  const host = readSignInHost()
  if (!secret || !host) {
    return NextResponse.json(
      { error: 'Wallet authentication is not configured.' },
      { status: 503 }
    )
  }

  const body = (await request.json().catch(() => null)) as {
    address?: string
  } | null

  if (
    typeof body?.address !== 'string' ||
    !StrKey.isValidEd25519PublicKey(body.address)
  ) {
    return NextResponse.json(
      { error: 'A Stellar account id is required.' },
      { status: 400 }
    )
  }

  const { message, mac } = issueChallenge(secret, {
    address: body.address,
    host,
    networkPassphrase: STELLAR_CONFIG.networkPassphrase,
  })
  return NextResponse.json({
    challenge: message,
    mac,
    expiresInSeconds: CHALLENGE_TTL_SECONDS,
  })
}
