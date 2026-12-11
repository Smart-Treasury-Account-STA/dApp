import { createHmac } from 'node:crypto'
import { describe, expect, it } from 'vitest'

import {
  CHALLENGE_TTL_SECONDS,
  issueChallenge,
  verifyChallenge,
} from '@/lib/auth/challenge'

const SECRET = 'operator-token-under-test'
const ADDRESS = 'GCWFJKLE45TMVZS42TMIYKAORKGBWE74753YPOSCC5ESJR2G2UMBXBDB'
const OTHER = 'GDU3LDGZOCJIB6MIKQWK5AICFFEWVC2FJ2BDEVXG37XXSKWIZ7OXVCAS'
const HOST = 'smarttreasury.io'
const MAINNET = 'Public Global Stellar Network ; September 2015'
const TESTNET = 'Test SDF Network ; September 2015'
const NOW = 1_757_500_000

const EXPECTED = { host: HOST, networkPassphrase: MAINNET }

function issue(
  overrides: Partial<{ address: string; host: string; network: string }> = {},
  now = NOW
) {
  return issueChallenge(
    SECRET,
    {
      address: overrides.address ?? ADDRESS,
      host: overrides.host ?? HOST,
      networkPassphrase: overrides.network ?? MAINNET,
    },
    now
  )
}

describe('issueChallenge', () => {
  it('refuses to issue for anything but a Stellar account id', () => {
    expect(() => issue({ address: 'not-an-address' })).toThrow(
      /Stellar account id/
    )
  })

  it('writes a message a person can read in the wallet prompt', () => {
    // What the wallet shows is the whole of what the person agrees to, so it
    // has to say where, who, and on which network, in words.
    const { message } = issue()
    const lines = message.split('\n')

    expect(lines[0]).toBe(
      `${HOST} wants you to sign in to Smart Treasury with your Stellar account:`
    )
    expect(lines[1]).toBe(ADDRESS)
    expect(lines[2]).toBe('')
    expect(lines[3]).toBe(`Network: ${MAINNET}`)
    expect(lines[4]).toBe(`Issued at: ${new Date(NOW * 1000).toISOString()}`)
    expect(lines[5]).toMatch(/^Nonce: [0-9a-f]{32}$/)
    expect(lines).toHaveLength(6)
  })

  it('keeps the MAC out of the text the wallet shows', () => {
    const { message, mac } = issue()
    expect(mac).toMatch(/^[0-9a-f]{64}$/)
    expect(message).not.toContain(mac)
  })

  it('never issues the same challenge twice, even in the same second', () => {
    // Two challenges for one address in one second must not be
    // interchangeable, or a signature for the first would satisfy the second.
    expect(issue().message).not.toBe(issue().message)
  })
})

describe('verifyChallenge', () => {
  it('returns the address the challenge was issued for', () => {
    expect(verifyChallenge(SECRET, issue(), EXPECTED, NOW)).toEqual({
      ok: true,
      address: ADDRESS,
    })
  })

  it('still accepts it at the last second of its window', () => {
    expect(
      verifyChallenge(SECRET, issue(), EXPECTED, NOW + CHALLENGE_TTL_SECONDS)
    ).toEqual({ ok: true, address: ADDRESS })
  })

  it('rejects it one second later, as expired', () => {
    expect(
      verifyChallenge(
        SECRET,
        issue(),
        EXPECTED,
        NOW + CHALLENGE_TTL_SECONDS + 1
      )
    ).toEqual({ ok: false, reason: 'expired' })
  })

  it('rejects a challenge dated in the future', () => {
    expect(verifyChallenge(SECRET, issue({}, NOW + 60), EXPECTED, NOW)).toEqual(
      { ok: false, reason: 'expired' }
    )
  })

  it('rejects a challenge minted with a different secret', () => {
    const forged = issueChallenge(
      'another-secret',
      { address: ADDRESS, host: HOST, networkPassphrase: MAINNET },
      NOW
    )
    expect(verifyChallenge(SECRET, forged, EXPECTED, NOW)).toEqual({
      ok: false,
      reason: 'invalid',
    })
  })

  it('rejects an address swapped into a valid challenge', () => {
    // The address is inside the MAC'd text, so rewriting it invalidates the
    // whole thing -- otherwise anyone could turn their own challenge into a
    // challenge for someone else's address.
    const challenge = issue()
    expect(
      verifyChallenge(
        SECRET,
        { ...challenge, message: challenge.message.replace(ADDRESS, OTHER) },
        EXPECTED,
        NOW
      )
    ).toEqual({ ok: false, reason: 'invalid' })
  })

  it('rejects a genuine challenge issued for another host', () => {
    // Everything else about it is right: this server's MAC, in its window,
    // on this network. Only the host the person was shown differs.
    const elsewhere = issue({ host: 'sta-dapp.vercel.app' })
    expect(verifyChallenge(SECRET, elsewhere, EXPECTED, NOW)).toEqual({
      ok: false,
      reason: 'wrong-host',
    })
    expect(
      verifyChallenge(
        SECRET,
        elsewhere,
        { ...EXPECTED, host: 'sta-dapp.vercel.app' },
        NOW
      )
    ).toEqual({ ok: true, address: ADDRESS })
  })

  it('rejects a genuine challenge issued for another network', () => {
    const testnet = issue({ network: TESTNET })
    expect(verifyChallenge(SECRET, testnet, EXPECTED, NOW)).toEqual({
      ok: false,
      reason: 'wrong-network',
    })
    expect(
      verifyChallenge(
        SECRET,
        testnet,
        { ...EXPECTED, networkPassphrase: TESTNET },
        NOW
      )
    ).toEqual({ ok: true, address: ADDRESS })
  })

  it('rejects the old `sta-auth:` challenge, whole or split at its MAC', () => {
    // What this server issued before the readable message. A console still
    // running the old bundle sends one of these two shapes; both must come
    // back as an ordinary rejection.
    const body = `sta-auth:${ADDRESS}:${NOW}:${'ab'.repeat(16)}`
    const oldMac = createHmac('sha256', SECRET).update(body).digest('hex')

    expect(
      verifyChallenge(SECRET, { message: `${body}.${oldMac}` }, EXPECTED, NOW)
    ).toEqual({ ok: false, reason: 'invalid' })
    expect(
      verifyChallenge(SECRET, { message: body, mac: oldMac }, EXPECTED, NOW)
    ).toEqual({ ok: false, reason: 'invalid' })
  })

  it('returns a rejection, not a throw, for malformed input', () => {
    const invalid = { ok: false, reason: 'invalid' }
    expect(verifyChallenge(SECRET, {}, EXPECTED, NOW)).toEqual(invalid)
    expect(
      verifyChallenge(SECRET, { message: '', mac: '' }, EXPECTED, NOW)
    ).toEqual(invalid)
    expect(
      verifyChallenge(SECRET, { message: 'a', mac: 'not-hex' }, EXPECTED, NOW)
    ).toEqual(invalid)
    expect(
      verifyChallenge(
        SECRET,
        { message: issue().message, mac: 'ab' },
        EXPECTED,
        NOW
      )
    ).toEqual(invalid)
  })
})
