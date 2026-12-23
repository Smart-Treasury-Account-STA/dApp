import { Keypair } from '@stellar/stellar-sdk'
import { createHmac } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { POST as postChallenge } from '@/app/api/auth/challenge/route'
import {
  DELETE as deleteSession,
  GET as getSession,
  POST as postSession,
} from '@/app/api/relayer/session/route'
import { STELLAR_CONFIG } from '@/config'
import { issueChallenge } from '@/lib/auth/challenge'
import { RELAYER_SESSION_COOKIE } from '@/lib/relayer/session'

/**
 * The sign-in routes driven as the console drives them: ask
 * `/api/auth/challenge` for a message, have the wallet sign it, hand both to
 * `/api/relayer/session`. The URLs carry the `/app` base path the dApp is
 * served under.
 *
 * The host the message names is configuration (`AUTH_ALLOWED_HOSTS`), never
 * the request: in production the request reaches this deployment through the
 * marketing proxy, under a host people do not see, and a caller can shape
 * the URL a handler is given.
 */

// The session route imports the per-treasury guard, which reaches the chain
// and the registry. Nothing here needs it.
vi.mock('@/lib/auth/treasuryAccess', () => ({
  mayQueueForTreasury: vi.fn(),
}))
// Session epochs (revocation) are tested with a real database in
// `app/api/relayer/session/revocation.test.ts`; here every address is at 0.
vi.mock('@/lib/relayer/sessionEpochs', () => ({
  readSessionEpoch: vi.fn(async () => 0),
  revokeSessions: vi.fn(async () => true),
}))

const SECRET = 'operator-token-under-test'
const CANONICAL = 'smarttreasury.io'
// What the function sees behind the marketing proxy.
const PROXIED = 'https://sta-dapp.vercel.app'
const MAINNET = 'Public Global Stellar Network ; September 2015'

function post(
  url: string,
  body: unknown,
  headers: Record<string, string> = {}
) {
  return new Request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })
}

async function requestChallenge(
  origin: string,
  address: string,
  headers: Record<string, string> = {}
) {
  const response = await postChallenge(
    post(`${origin}/app/api/auth/challenge`, { address }, headers)
  )
  expect(response.status).toBe(200)
  return (await response.json()) as { challenge: string; mac: string }
}

function openSession(origin: string, body: unknown) {
  return postSession(post(`${origin}/app/api/relayer/session`, body))
}

function signed(wallet: Keypair, message: string) {
  return wallet.signMessage(message).toString('base64')
}

function sessionCookieFrom(response: Response) {
  const header = response.headers.get('set-cookie') ?? ''
  const match = new RegExp(`${RELAYER_SESSION_COOKIE}=([^;]*)`).exec(header)
  return match?.[1]
}

beforeEach(() => {
  vi.stubEnv('RELAYER_ADMIN_TOKEN', SECRET)
  vi.stubEnv('AUTH_ALLOWED_HOSTS', `${CANONICAL},sta-dapp.vercel.app`)
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('sign-in, challenge to session', () => {
  it('names the configured host and this network in the message, and opens a session for the signer', async () => {
    const wallet = Keypair.random()
    const { challenge, mac } = await requestChallenge(
      PROXIED,
      wallet.publicKey()
    )

    expect(challenge).toMatch(
      new RegExp(
        `^smarttreasury\\.io wants you to sign in to Smart Treasury with your Stellar account:\\n${wallet.publicKey()}\\n\\nNetwork: ${STELLAR_CONFIG.networkPassphrase}\\n`
      )
    )

    const response = await openSession(PROXIED, {
      challenge,
      mac,
      signedMessage: signed(wallet, challenge),
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      ok: true,
      subject: wallet.publicKey(),
    })

    const cookie = sessionCookieFrom(response)
    expect(cookie).toBeTruthy()
    const probe = await getSession(
      new Request(`${PROXIED}/app/api/relayer/session`, {
        headers: { cookie: `${RELAYER_SESSION_COOKIE}=${cookie}` },
      })
    )
    expect(await probe.json()).toEqual({
      active: true,
      subject: wallet.publicKey(),
      available: true,
    })
  })

  it('never lets the request choose the host the message names', async () => {
    // A relay calling this endpoint server-side controls the URL the handler
    // is given and every forwarding header. None of it may reach the text
    // the victim's wallet will show.
    const wallet = Keypair.random()
    const { challenge } = await requestChallenge(
      'https://evil.example',
      wallet.publicKey(),
      {
        host: 'evil.example',
        'x-forwarded-host': 'evil.example',
        origin: 'https://evil.example',
      }
    )

    expect(challenge.split('\n')[0]).toBe(
      `${CANONICAL} wants you to sign in to Smart Treasury with your Stellar account:`
    )
  })

  it('does not hold the session request to its own host either', async () => {
    // The request host is caller-shaped, so comparing against it would
    // protect nothing -- and behind the proxy it differs from the one the
    // person saw anyway. What counts is the host inside the MAC.
    const wallet = Keypair.random()
    const { challenge, mac } = await requestChallenge(
      PROXIED,
      wallet.publicKey()
    )

    const response = await openSession('https://elsewhere.example', {
      challenge,
      mac,
      signedMessage: signed(wallet, challenge),
    })

    expect(response.status).toBe(200)
  })

  it('refuses a genuine, signed challenge naming a host other than the configured one', async () => {
    // This server's MAC, in its window, on this network: only the host the
    // person was shown differs -- as a message minted before the host was
    // configured, or by a deployment sharing the secret, would.
    const wallet = Keypair.random()
    const issue = (host: string) =>
      issueChallenge(SECRET, {
        address: wallet.publicKey(),
        host,
        networkPassphrase: STELLAR_CONFIG.networkPassphrase,
      })

    const elsewhere = issue('sta-dapp.vercel.app')
    const refused = await openSession(PROXIED, {
      challenge: elsewhere.message,
      mac: elsewhere.mac,
      signedMessage: signed(wallet, elsewhere.message),
    })
    expect(refused.status).toBe(401)
    expect(await refused.json()).toEqual({
      error: 'This sign-in message was issued for another site.',
    })
    expect(sessionCookieFrom(refused)).toBeUndefined()

    const here = issue(CANONICAL)
    const accepted = await openSession(PROXIED, {
      challenge: here.message,
      mac: here.mac,
      signedMessage: signed(wallet, here.message),
    })
    expect(accepted.status).toBe(200)
  })

  it('refuses a genuine, signed challenge issued for another network', async () => {
    // Minted with this server's secret for this host: only the network
    // differs from the one this deployment is configured for.
    expect(STELLAR_CONFIG.networkPassphrase).not.toBe(MAINNET)
    const wallet = Keypair.random()
    const issue = (networkPassphrase: string) =>
      issueChallenge(SECRET, {
        address: wallet.publicKey(),
        host: CANONICAL,
        networkPassphrase,
      })

    const elsewhere = issue(MAINNET)
    const refused = await openSession(PROXIED, {
      challenge: elsewhere.message,
      mac: elsewhere.mac,
      signedMessage: signed(wallet, elsewhere.message),
    })
    expect(refused.status).toBe(401)
    expect(await refused.json()).toEqual({
      error: 'This sign-in message was issued for another Stellar network.',
    })

    const here = issue(STELLAR_CONFIG.networkPassphrase)
    const accepted = await openSession(PROXIED, {
      challenge: here.message,
      mac: here.mac,
      signedMessage: signed(wallet, here.message),
    })
    expect(accepted.status).toBe(200)
  })

  it('refuses the message without the MAC it was issued with', async () => {
    // What a console still running the previous bundle sends: it signs the
    // `challenge` field and knows nothing of `mac`.
    const wallet = Keypair.random()
    const { challenge } = await requestChallenge(PROXIED, wallet.publicKey())

    const response = await openSession(PROXIED, {
      challenge,
      signedMessage: signed(wallet, challenge),
    })

    expect(response.status).toBe(401)
    expect(await response.json()).toEqual({ error: 'Invalid credentials.' })
  })

  it('refuses an old `sta-auth:` challenge with a 401, whole or split', async () => {
    const wallet = Keypair.random()
    const body = `sta-auth:${wallet.publicKey()}:${Math.floor(Date.now() / 1000)}:${'ab'.repeat(16)}`
    const oldMac = createHmac('sha256', SECRET).update(body).digest('hex')
    const whole = `${body}.${oldMac}`

    for (const attempt of [
      { challenge: whole, signedMessage: signed(wallet, whole) },
      { challenge: body, mac: oldMac, signedMessage: signed(wallet, body) },
    ]) {
      const response = await openSession(PROXIED, attempt)
      expect(response.status).toBe(401)
      expect(await response.json()).toEqual({ error: 'Invalid credentials.' })
    }
  })
})

describe('sign-in without a configured host', () => {
  it('fails closed in production, issuing nothing and opening nothing', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('AUTH_ALLOWED_HOSTS', undefined)
    const wallet = Keypair.random()

    const challenge = await postChallenge(
      post(`${PROXIED}/app/api/auth/challenge`, {
        address: wallet.publicKey(),
      })
    )
    expect(challenge.status).toBe(503)
    expect(await challenge.json()).toEqual({
      error: 'Wallet authentication is not configured.',
    })

    // Even a challenge that would otherwise verify: with no host configured
    // there is nothing to hold its host to.
    const minted = issueChallenge(SECRET, {
      address: wallet.publicKey(),
      host: 'localhost:3000',
      networkPassphrase: STELLAR_CONFIG.networkPassphrase,
    })
    const session = await openSession(PROXIED, {
      challenge: minted.message,
      mac: minted.mac,
      signedMessage: signed(wallet, minted.message),
    })
    expect(session.status).toBe(503)
    expect(sessionCookieFrom(session)).toBeUndefined()
  })
})

describe('sign-out', () => {
  it('clears the session cookie on the path it was set on', async () => {
    const response = await deleteSession(
      new Request(`${PROXIED}/app/api/relayer/session`, { method: 'DELETE' })
    )

    expect(response.status).toBe(200)
    const header = response.headers.get('set-cookie') ?? ''
    expect(header).toMatch(new RegExp(`^${RELAYER_SESSION_COOKIE}=;`))
    expect(header).toMatch(/Path=\/(;|$)/)
    expect(header).toMatch(/Max-Age=0/)
  })

  it('still clears it when the server has no admin token configured', async () => {
    // Leaving must never depend on the configuration signing in needs.
    vi.stubEnv('RELAYER_ADMIN_TOKEN', undefined)

    const response = await deleteSession(
      new Request(`${PROXIED}/app/api/relayer/session`, { method: 'DELETE' })
    )

    expect(response.status).toBe(200)
    expect(response.headers.get('set-cookie')).toMatch(/Max-Age=0/)
  })
})
