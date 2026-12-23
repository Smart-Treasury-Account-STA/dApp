import { createHmac, timingSafeEqual } from 'node:crypto'

export const RELAYER_SESSION_COOKIE = 'sta_relayer_session'
export const RELAYER_SESSION_TTL_SECONDS = 60 * 60 * 24 * 7

/**
 * The wallet session cookie (named for the relayer, which it first served).
 * It is no longer relayer-only: the treasury details routes (names and
 * contacts) authorize with the same cookie.
 *
 * The cookie: `<subject>.<epoch>.<expiresAt>.<mac>`, where the subject is
 * the Stellar address that proved itself by signing a challenge
 * (`POST /api/relayer/session`), and the epoch is that address's session
 * epoch when it signed in. Signing out (`DELETE /api/relayer/session`)
 * moves the epoch on, which ends every session of the address, copies
 * included: the cookie lasts 7 days, but a copy taken from the browser
 * stops working at sign-out, not at expiry. The epoch check reads the
 * database (`readRelayerSessionSubject` in `auth.ts`); this module only
 * mints and reads the value.
 *
 * The session used to carry a second kind of subject, `operator`, minted
 * from the shared admin token for the console's unlock panel. That panel is
 * gone: everything a user does from the console is authorized per treasury
 * by the address in this cookie, and the two remaining operator actions --
 * running the batch, listing every treasury's jobs -- take the token as a
 * header (`x-relayer-token`, from the CLI) or a signed delivery (QStash).
 * So the only subject a session can have is an address.
 *
 * The subject, the epoch and the expiry are inside the MAC'd payload:
 * rewriting one invalidates the session rather than turning one address
 * into another or a revoked session into a live one.
 */
function sign(
  secret: string,
  subject: string,
  epoch: number,
  expiresAt: number
) {
  return createHmac('sha256', secret)
    .update(`relayer-session:${subject}:${epoch}:${expiresAt}`)
    .digest('hex')
}

export type SessionClaim = { subject: string; epoch: number }

export function createSessionValue(
  secret: string,
  subject: string,
  epoch: number,
  now = Math.floor(Date.now() / 1000)
) {
  if (subject.includes('.')) {
    throw new Error('A session subject cannot contain the field separator.')
  }
  if (!Number.isSafeInteger(epoch) || epoch < 0) {
    throw new Error('A session epoch must be a whole number.')
  }
  const expiresAt = now + RELAYER_SESSION_TTL_SECONDS
  return `${subject}.${epoch}.${expiresAt}.${sign(secret, subject, epoch, expiresAt)}`
}

const WHOLE_NUMBER = /^\d+$/

/**
 * The address and epoch of a session value this server minted and that has
 * not expired, or null when the cookie is absent, expired, malformed, or
 * not minted here. Whether the epoch is still current is the caller's
 * check.
 */
export function readSessionClaim(
  secret: string,
  value: string | undefined,
  now = Math.floor(Date.now() / 1000)
): SessionClaim | null {
  if (!value) return null

  const fields = value.split('.')
  if (fields.length !== 4) return null
  const [subject, rawEpoch, rawExpiry, mac] = fields
  if (!subject || !mac || !WHOLE_NUMBER.test(rawEpoch)) return null

  const epoch = Number(rawEpoch)
  const expiresAt = Number(rawExpiry)
  if (!Number.isSafeInteger(epoch)) return null
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= now) return null

  const expected = Buffer.from(sign(secret, subject, epoch, expiresAt), 'hex')
  const received = Buffer.from(mac, 'hex')
  if (
    expected.length !== received.length ||
    !timingSafeEqual(expected, received)
  ) {
    return null
  }
  return { subject, epoch }
}
