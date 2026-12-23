import { timingSafeEqual } from 'node:crypto'

import { mayQueueForTreasury } from '@/lib/auth/treasuryAccess'
import { RELAYER_SESSION_COOKIE, readSessionClaim } from '@/lib/relayer/session'
import type { SessionClaim } from '@/lib/relayer/session'
import { readSessionEpoch, revokeSessions } from '@/lib/relayer/sessionEpochs'

function tokensMatch(a: string, b: string) {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}

function readCookie(request: Request, name: string): string | undefined {
  const header = request.headers.get('cookie')
  if (!header) {
    return undefined
  }

  for (const part of header.split(';')) {
    const separatorIndex = part.indexOf('=')
    if (separatorIndex === -1) {
      continue
    }
    const key = part.slice(0, separatorIndex).trim()
    if (key === name) {
      // The session cookie value is always `<strkey>.<digits>.<digits>.<hex>` (see
      // createSessionValue), none of which can contain percent-encoded
      // bytes, so no decodeURIComponent is needed here (and it could
      // otherwise throw on a malformed cookie, turning a clean 401 into a
      // 500).
      return part.slice(separatorIndex + 1).trim()
    }
  }

  return undefined
}

function requireAdminToken() {
  const adminToken = process.env.RELAYER_ADMIN_TOKEN
  if (!adminToken) {
    throw new Error(
      'RELAYER_ADMIN_TOKEN must be configured before mutating relayer jobs.'
    )
  }
  return adminToken
}

function hasHeaderToken(request: Request, adminToken: string) {
  const headerToken = request.headers.get('x-relayer-token')
  return Boolean(headerToken && tokensMatch(headerToken, adminToken))
}

/** The cookie's address and epoch when this server minted it and it has not
 * expired: no database read, so a forged cookie costs nothing. */
function readCookieClaim(request: Request): SessionClaim | null {
  const adminToken = process.env.RELAYER_ADMIN_TOKEN
  if (!adminToken) return null
  return readSessionClaim(
    adminToken,
    readCookie(request, RELAYER_SESSION_COOKIE)
  )
}

/**
 * The address the request's relayer session cookie belongs to, or null.
 * Every authenticated read goes through here.
 *
 * A cookie is a session only while its epoch is its address's current one
 * (one primary-key lookup): signing out ends every copy. When the epoch
 * cannot be read there is no session, never a pass -- including on a
 * database without migration 0003, where no session could be revoked.
 *
 * Deliberately blind to `x-relayer-token`: that header authorizes one
 * operator call, it is not a session, and it names no address.
 *
 * Exists so the console can ask the server whether the httpOnly cookie it
 * cannot read is still valid -- without it, a page refresh would prompt the
 * wallet to sign again while the server would still accept the call.
 */
export async function readRelayerSessionSubject(
  request: Request
): Promise<string | null> {
  const claim = readCookieClaim(request)
  if (!claim) return null
  try {
    return (await readSessionEpoch(claim.subject)) === claim.epoch
      ? claim.subject
      : null
  } catch (error) {
    console.error('Could not read the session epoch; no session.', error)
    return null
  }
}

/**
 * Ends every session of the address the request's cookie belongs to, if
 * the cookie is a live session: a revoked or forged one revokes nothing.
 * Returns whether sessions were revoked; throws when the epoch cannot be
 * written.
 */
export async function revokeRelayerSessions(request: Request) {
  const claim = readCookieClaim(request)
  if (!claim) return false
  return revokeSessions(claim.subject, claim.epoch)
}

/**
 * Authorizes an operator action: the `x-relayer-token` header, matched
 * against `RELAYER_ADMIN_TOKEN` with a timing-safe comparison. That is the
 * credential `pnpm relayer:run` sends; the console never holds it.
 *
 * A session cookie does not pass here on purpose. Sessions belong to wallet
 * addresses and are scoped per treasury by `requireTreasuryAccess`; the
 * actions behind this gate -- running the whole batch, listing every
 * treasury's jobs -- are not scoped to one treasury, and no single
 * treasury's signer should be able to reach into them.
 *
 * Throws when the header is absent or wrong.
 */
export function requireRelayerAdmin(request: Request) {
  if (hasHeaderToken(request, requireAdminToken())) {
    return
  }

  throw new Error('Unauthorized relayer request.')
}

/**
 * Authorizes a request to act on one specific treasury's relayer queue.
 *
 * Two callers pass. The operator -- `x-relayer-token` -- keeps blanket
 * access, because that is what the CLI uses. A wallet session passes only
 * for a treasury whose signers include the address it proved, which is the
 * check that makes the queue usable without handing every user the
 * operator's shared secret.
 */
export async function requireTreasuryAccess(
  request: Request,
  smartAccountId: string
) {
  if (hasHeaderToken(request, requireAdminToken())) {
    return
  }

  const subject = await readRelayerSessionSubject(request)
  if (!subject) {
    throw new Error('Unauthorized relayer request.')
  }
  if (await mayQueueForTreasury(subject, smartAccountId)) {
    return
  }

  throw new Error(
    `Unauthorized relayer request: ${subject} is not a signer of ${smartAccountId}.`
  )
}
