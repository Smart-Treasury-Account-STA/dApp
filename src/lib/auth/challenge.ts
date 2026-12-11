import { StrKey } from '@stellar/stellar-sdk'
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

/**
 * How long a challenge stays signable. Short on purpose: the window is the
 * only thing bounding replay, because these challenges are stateless.
 */
export const CHALLENGE_TTL_SECONDS = 120

/**
 * Prefixed to the message before it is MAC'd. The same server secret keys
 * the session cookie; the tag keeps a MAC minted for one from ever standing
 * for the other.
 */
const MAC_TAG = 'sta-sign-in-v2\n'

/** What a challenge vouches for, besides the time it was issued. */
export type ChallengeClaims = {
  /** The Stellar account asked to sign. */
  address: string
  /** The site the person is signing in to (see `readSignInHost`). */
  host: string
  /** The network this deployment works on. */
  networkPassphrase: string
}

/**
 * What the wallet signs (`message`, shown to the person as is) and the
 * server's proof it wrote that exact text (`mac`). The two travel together
 * and come back together; only `message` is signed.
 */
export type Challenge = { message: string; mac: string }

export type ChallengeVerdict =
  | { ok: true; address: string }
  | {
      ok: false
      reason: 'invalid' | 'expired' | 'wrong-host' | 'wrong-network'
    }

/**
 * The text a wallet shows when asked to sign in. Every line is something the
 * person can check against what they see: the site in their address bar, the
 * account their wallet has selected, the network it is on.
 */
function renderMessage(
  claims: ChallengeClaims,
  issuedAt: number,
  nonce: string
) {
  return [
    `${claims.host} wants you to sign in to Smart Treasury with your Stellar account:`,
    claims.address,
    '',
    `Network: ${claims.networkPassphrase}`,
    `Issued at: ${new Date(issuedAt * 1000).toISOString()}`,
    `Nonce: ${nonce}`,
  ].join('\n')
}

// Anchored and line by line: the host may carry a port, the timestamp has
// colons, and the passphrase has a ` ; ` -- no single separator splits it.
const MESSAGE_PATTERN =
  /^(?<host>\S+) wants you to sign in to Smart Treasury with your Stellar account:\n(?<address>G[A-Z2-7]{55})\n\nNetwork: (?<network>[^\n]+)\nIssued at: (?<issuedAt>[^\n]+)\nNonce: [0-9a-f]{32}$/

/**
 * Issues a sign-in message for `claims.address` to sign, with a MAC proving
 * this server wrote it.
 *
 * Deliberately stateless. A nonce kept server-side would have to be readable
 * by whichever serverless instance receives the *next* request, which means a
 * database round trip on the login path and a row to expire. Instead the
 * message carries the address, host, network and issue time in plain sight,
 * MAC'd with a server-only secret: the instance that verifies it needs
 * nothing but that secret to know it issued the thing, where, and when.
 *
 * The trade-off is honest and bounded: within its TTL a challenge is not
 * single-use, so a signature captured in that window could be replayed. What
 * that buys an attacker is a session for an address they were already able to
 * make sign -- not the ability to forge one for an address they cannot. Making
 * it single-use means storing spent nonces, which is the database round trip
 * this avoids; revisit if the window ever needs to be long.
 *
 * The nonce is not what makes the challenge unforgeable (the MAC is). It is
 * what stops two challenges issued to the same address in the same second
 * from being the same text, so a signature for one is not a signature for
 * the other.
 */
export function issueChallenge(
  secret: string,
  claims: ChallengeClaims,
  now = Math.floor(Date.now() / 1000)
): Challenge {
  if (!StrKey.isValidEd25519PublicKey(claims.address)) {
    throw new Error('A challenge can only be issued for a Stellar account id.')
  }
  const message = renderMessage(claims, now, randomBytes(16).toString('hex'))
  return { message, mac: sign(secret, message) }
}

/**
 * Checks a challenge came back as this server issued it, in its window, for
 * the host and network the caller expects, and returns the address it names.
 *
 * The MAC is checked first and over the exact text, so nothing about a
 * message this server did not write is ever parsed or reported on. The
 * reasons after that are for the person: "expired" and "another site" call
 * for different next steps.
 *
 * Never throws on bad input: every rejection here is an ordinary
 * unauthenticated request, not an exceptional condition.
 */
export function verifyChallenge(
  secret: string,
  challenge: { message?: string; mac?: string },
  expected: { host: string; networkPassphrase: string },
  now = Math.floor(Date.now() / 1000)
): ChallengeVerdict {
  const { message, mac } = challenge
  if (!message || !mac || !macsMatch(sign(secret, message), mac)) {
    return { ok: false, reason: 'invalid' }
  }

  const fields = MESSAGE_PATTERN.exec(message)?.groups
  if (!fields || !StrKey.isValidEd25519PublicKey(fields.address)) {
    return { ok: false, reason: 'invalid' }
  }

  const issuedAtMs = Date.parse(fields.issuedAt)
  if (!Number.isSafeInteger(issuedAtMs)) {
    return { ok: false, reason: 'invalid' }
  }
  const issuedAt = Math.floor(issuedAtMs / 1000)
  // A challenge from the future is as wrong as an expired one: it means the
  // MAC held for a message this server did not issue now, which cannot
  // happen, or that clocks moved. Either way, refuse rather than widen the
  // window.
  if (issuedAt > now || now - issuedAt > CHALLENGE_TTL_SECONDS) {
    return { ok: false, reason: 'expired' }
  }

  if (fields.host !== expected.host) {
    return { ok: false, reason: 'wrong-host' }
  }
  if (fields.network !== expected.networkPassphrase) {
    return { ok: false, reason: 'wrong-network' }
  }
  return { ok: true, address: fields.address }
}

function sign(secret: string, message: string) {
  return createHmac('sha256', secret)
    .update(MAC_TAG + message)
    .digest('hex')
}

function macsMatch(expected: string, received: string) {
  const left = Buffer.from(expected, 'hex')
  const right = Buffer.from(received, 'hex')
  return left.length === right.length && timingSafeEqual(left, right)
}
