import { NextResponse } from 'next/server'

import { STELLAR_CONFIG } from '@/config'
import { verifyChallenge } from '@/lib/auth/challenge'
import type { ChallengeVerdict } from '@/lib/auth/challenge'
import { readSignInHost } from '@/lib/auth/signInHost'
import { verifyWalletSignature } from '@/lib/auth/walletProof'
import {
  readRelayerSessionSubject,
  revokeRelayerSessions,
} from '@/lib/relayer/auth'
import {
  RELAYER_SESSION_COOKIE,
  RELAYER_SESSION_TTL_SECONDS,
  createSessionValue,
} from '@/lib/relayer/session'
import { readSessionEpoch } from '@/lib/relayer/sessionEpochs'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Set and cleared with the same attributes, or the browser keeps two. */
const COOKIE_OPTIONS = {
  httpOnly: true,
  sameSite: 'strict',
  secure: process.env.NODE_ENV === 'production',
  path: '/',
} as const

const REJECTIONS: Record<
  Extract<ChallengeVerdict, { ok: false }>['reason'],
  string
> = {
  invalid: 'Invalid credentials.',
  expired: 'The sign-in request expired. Try again.',
  'wrong-host': 'This sign-in message was issued for another site.',
  'wrong-network':
    'This sign-in message was issued for another Stellar network.',
}

/**
 * Reports whether the caller's session cookie is still live, and for which
 * address.
 *
 * Unauthenticated on purpose: it *is* the authentication check, and it
 * reveals nothing a caller does not already hold -- only whether the cookie
 * they already sent is valid. Without it the console cannot know, because
 * the cookie is httpOnly, and it would prompt the wallet to sign again on
 * every page load while the server kept accepting the calls behind them.
 *
 * Not a claim of authorization: the routes decide that per treasury.
 */
export async function GET(request: Request) {
  const subject = await readRelayerSessionSubject(request)
  // Whether signing in can work at all here: the token keys the cookie's MAC
  // and the host is what the sign-in message names. Lets the UI explain a
  // deployment where sessions are impossible instead of failing the signature.
  const available =
    Boolean(process.env.RELAYER_ADMIN_TOKEN) && readSignInHost() !== null
  return NextResponse.json({ active: subject !== null, subject, available })
}

/**
 * Opens a session for a wallet: `{ challenge, mac, signedMessage }` proves it
 * holds the key for the address the challenge was issued to. The subject of
 * the resulting session is that address, which is what lets a later route
 * scope work to the treasuries the address may act on.
 *
 * The session lasts 7 days, or until the address signs out: the cookie
 * carries the address's current session epoch, which signing out moves on.
 *
 * The message must name this deployment's sign-in host and network -- the
 * two things it told the person, beyond their own address. The host is
 * `AUTH_ALLOWED_HOSTS`'s first entry, not the host this request reached:
 * that one is caller-shaped, and behind the marketing proxy it is not the
 * one the person saw. Without a configured host nothing is accepted.
 *
 * There is no token-based variant. The operator's credential is the
 * `x-relayer-token` header on the calls that need it (the CLI runner); it
 * never becomes a browser session, so it never has to be typed into one.
 */
export async function POST(request: Request) {
  const adminToken = process.env.RELAYER_ADMIN_TOKEN
  if (!adminToken) {
    return NextResponse.json(
      { error: 'Relayer admin token is not configured.' },
      { status: 500 }
    )
  }

  const host = readSignInHost()
  if (!host) {
    return NextResponse.json(
      { error: 'Wallet authentication is not configured.' },
      { status: 503 }
    )
  }

  const body = (await request.json().catch(() => null)) as {
    challenge?: unknown
    mac?: unknown
    signedMessage?: unknown
  } | null

  // The address comes from the message the server itself minted, never from
  // the request body -- a caller cannot name the address they want to
  // become, only sign the one they were given.
  const message =
    typeof body?.challenge === 'string' ? body.challenge : undefined
  const verdict = verifyChallenge(
    adminToken,
    { message, mac: typeof body?.mac === 'string' ? body.mac : undefined },
    {
      host,
      networkPassphrase: STELLAR_CONFIG.networkPassphrase,
    }
  )
  if (!verdict.ok) {
    return NextResponse.json(
      { error: REJECTIONS[verdict.reason] },
      { status: 401 }
    )
  }

  const signedMessage =
    typeof body?.signedMessage === 'string' ? body.signedMessage : undefined
  if (
    !message ||
    !verifyWalletSignature(verdict.address, message, signedMessage)
  ) {
    return NextResponse.json({ error: REJECTIONS.invalid }, { status: 401 })
  }

  const subject = verdict.address
  let epoch: number
  try {
    epoch = await readSessionEpoch(subject)
  } catch (error) {
    // A session the server could not revoke is not opened.
    console.error('Could not read the session epoch.', error)
    return NextResponse.json(
      { error: 'Could not open a session. Try again.' },
      { status: 503 }
    )
  }
  const response = NextResponse.json({ ok: true, subject })
  response.cookies.set(
    RELAYER_SESSION_COOKIE,
    createSessionValue(adminToken, subject, epoch),
    { ...COOKIE_OPTIONS, maxAge: RELAYER_SESSION_TTL_SECONDS }
  )
  return response
}

/**
 * Signs out: ends every session of the cookie's address -- copies of the
 * cookie taken from this browser included -- and clears the cookie. The
 * console calls it when the wallet disconnects.
 *
 * The address comes only from a cookie that is a live session: a revoked
 * or forged one revokes nothing, so it cannot keep signing the address out
 * of later sessions. Without one, this only clears the cookie, which grants
 * nothing; leaving must work even where signing in is misconfigured.
 *
 * The cookie is cleared even when the revocation cannot be written, but the
 * answer says so (503): copies would then stay valid until they expire.
 */
export async function DELETE(request: Request) {
  let revoked = true
  try {
    await revokeRelayerSessions(request)
  } catch (error) {
    console.error('Could not revoke the sessions.', error)
    revoked = false
  }
  const response = revoked
    ? NextResponse.json({ ok: true })
    : NextResponse.json(
        {
          error:
            'Signed out in this browser, but other copies of this session could not be revoked. Sign in and out again to retry.',
        },
        { status: 503 }
      )
  response.cookies.set(RELAYER_SESSION_COOKIE, '', {
    ...COOKIE_OPTIONS,
    maxAge: 0,
  })
  return response
}
