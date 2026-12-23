import { apiUrl } from '@/lib/basePath'
import type {
  QueueRelayerJobRequest,
  RelayerJobRecord,
} from '@/lib/relayer/types'

export async function fetchRelayerJobs(smartAccountId: string) {
  const response = await fetch(
    apiUrl(
      `/api/relayer/jobs?smartAccountId=${encodeURIComponent(smartAccountId)}`
    ),
    { cache: 'no-store' }
  )
  if (!response.ok) {
    throw new Error('Could not load relayer jobs.')
  }
  const payload = (await response.json()) as { jobs: RelayerJobRecord[] }
  return payload.jobs
}

export async function queueRelayerJob(input: QueueRelayerJobRequest) {
  const response = await fetch(apiUrl('/api/relayer/jobs'), {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  })
  if (!response.ok) {
    const payload = (await response.json()) as { error?: string }
    throw new Error(payload.error ?? 'Could not queue relayer job.')
  }
  const payload = (await response.json()) as { job: RelayerJobRecord }
  return payload.job
}

export async function executeRelayerJob(
  smartAccountId: string,
  intentId: string
) {
  const response = await fetch(
    apiUrl(
      `/api/relayer/jobs/${intentId}/execute?smartAccountId=${encodeURIComponent(smartAccountId)}`
    ),
    {
      method: 'POST',
      credentials: 'same-origin',
    }
  )
  if (!response.ok) {
    const payload = (await response.json()) as { error?: string }
    throw new Error(payload.error ?? 'Could not execute relayer job.')
  }
  const payload = (await response.json()) as { job: RelayerJobRecord }
  return payload.job
}

export type RelayerSessionState = {
  active: boolean
  /** The Stellar address the session belongs to, or null when there is none. */
  subject: string | null
  /** False when this deployment cannot open sessions at all (no token or sign-in host). */
  available: boolean
}

/**
 * What the httpOnly relayer session cookie currently is, if anything.
 *
 * The console cannot read that cookie, so on a fresh page it has no way to
 * know it is already open. Answers "no session" on any transport failure: a
 * console that wrongly believes it is authenticated shows enabled buttons
 * that fail at the server.
 */
export async function probeRelayerSession(): Promise<RelayerSessionState> {
  try {
    const response = await fetch(apiUrl('/api/relayer/session'), {
      credentials: 'same-origin',
    })
    if (!response.ok) return { active: false, subject: null, available: false }
    const payload = (await response.json()) as {
      active?: boolean
      subject?: string | null
      available?: boolean
    }
    return {
      active: payload.active === true,
      subject: payload.subject ?? null,
      available: payload.available === true,
    }
  } catch {
    return { active: false, subject: null, available: false }
  }
}

/**
 * Like `probeRelayerSession`, but a failure is an error, not an answer: a
 * non-ok response or a transport failure throws, so a query keeps its last
 * good data instead of reading a hiccup as "sign-in is not configured". A 200
 * is parsed as the server states it, `available` included.
 */
export async function fetchRelayerSessionState(): Promise<RelayerSessionState> {
  const response = await fetch(apiUrl('/api/relayer/session'), {
    credentials: 'same-origin',
  })
  if (!response.ok) {
    throw new Error(`Could not check sign-in (${response.status}).`)
  }
  const payload = (await response.json()) as {
    active?: boolean
    subject?: string | null
    available?: boolean
  }
  return {
    active: payload.active === true,
    subject: payload.subject ?? null,
    available: payload.available === true,
  }
}

/**
 * Opens a session as the connected wallet: asks the server for a sign-in
 * message, has the wallet sign it, and exchanges the signature -- with the
 * message and the server's MAC over it -- for the cookie.
 *
 * `sign` is passed in rather than imported so this module stays transport
 * only -- and so the caller decides which wallet does the signing.
 */
export async function openWalletRelayerSession(
  address: string,
  sign: (message: string) => Promise<string>
) {
  const challengeResponse = await fetch(apiUrl('/api/auth/challenge'), {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ address }),
  })
  if (!challengeResponse.ok) {
    const payload = (await challengeResponse.json()) as { error?: string }
    throw new Error(payload.error ?? 'Could not start wallet authentication.')
  }
  const { challenge, mac } = (await challengeResponse.json()) as {
    challenge: string
    mac: string
  }

  const signedMessage = await sign(challenge)

  const response = await fetch(apiUrl('/api/relayer/session'), {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ challenge, mac, signedMessage }),
  })
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as {
      error?: string
    } | null
    throw new Error(payload?.error ?? 'The wallet signature was not accepted.')
  }
}

const SIGN_OUT_UNREACHED =
  'Could not reach the server: this session may still be active. Disconnect again to end it.'

/**
 * Signs out: asks the server to revoke the session (every copy of the
 * cookie) and clear the httpOnly cookie, which the console cannot touch
 * itself.
 *
 * Resolves with what to tell the person when the sign-out is not known to
 * be complete, or null once it is:
 * - the server's own words when it says so (cookie cleared here, but
 *   copies stay valid until they expire);
 * - a warning when the request never reached it, or came back with no
 *   words: the cookie and the session may then be untouched, valid for up
 *   to seven days, and only another sign-out ends them.
 *
 * Never rejects. It runs as the wallet disconnects, and a failure here must
 * not hold that up. `ensureRelayerSession` still refuses to reuse a
 * leftover cookie for any other address.
 */
export async function closeRelayerSession(): Promise<string | null> {
  try {
    const response = await fetch(apiUrl('/api/relayer/session'), {
      method: 'DELETE',
      credentials: 'same-origin',
    })
    if (response.ok) return null
    const payload = (await response.json().catch(() => null)) as {
      error?: unknown
    } | null
    return typeof payload?.error === 'string'
      ? payload.error
      : SIGN_OUT_UNREACHED
  } catch {
    return SIGN_OUT_UNREACHED
  }
}

/**
 * Makes sure the session belongs to `address` before a call that needs one,
 * opening a wallet session when there is none -- or when the one there is
 * belongs to someone else.
 *
 * The second case is the one that bit on mainnet (2026-09-10): the cookie
 * outlives the wallet connection (by up to eight hours then, seven days
 * now), so switching the
 * connected wallet left the previous address's session in place and the
 * next queue went through under it, with no signature asked of the wallet
 * actually connected. The server had scoped it correctly to the *cookie's*
 * address; it was the console that let the two drift apart. A session is
 * proof for one address, so it is only reused for that address.
 *
 * Whether the address may act on a given treasury stays the server's
 * decision, per treasury. A returning wallet is still not asked to sign
 * twice within its session.
 */
export async function ensureRelayerSession(
  address: string,
  sign: (message: string) => Promise<string>
) {
  const state = await probeRelayerSession()
  if (state.active && state.subject === address) return state
  await openWalletRelayerSession(address, sign)
  return probeRelayerSession()
}
