import { Keypair } from '@stellar/stellar-sdk'
import { describe, expect, it } from 'vitest'

import { issueChallenge, verifyChallenge } from '@/lib/auth/challenge'
import type { Challenge } from '@/lib/auth/challenge'
import { verifyWalletSignature } from '@/lib/auth/walletProof'

/**
 * The two halves compose the way `POST /api/relayer/session` composes them.
 * Each half is covered on its own; this is here because the mistake that
 * would slip past both is passing the wrong string to the second one -- some
 * text other than the message the server issued -- which each unit test would
 * happily keep passing.
 */
const SECRET = 'operator-token-under-test'
const CONTEXT = {
  host: 'smarttreasury.io',
  networkPassphrase: 'Public Global Stellar Network ; September 2015',
}

function issueFor(address: string) {
  return issueChallenge(SECRET, { address, ...CONTEXT })
}

function authenticate(challenge: Challenge, signedMessage: string) {
  const verdict = verifyChallenge(SECRET, challenge, CONTEXT)
  if (!verdict.ok) return null
  return verifyWalletSignature(
    verdict.address,
    challenge.message,
    signedMessage
  )
    ? verdict.address
    : null
}

describe('challenge to session, end to end', () => {
  it('resolves to the address that signed the message it was given', () => {
    const wallet = Keypair.random()
    const challenge = issueFor(wallet.publicKey())
    const signed = wallet.signMessage(challenge.message).toString('base64')

    expect(authenticate(challenge, signed)).toBe(wallet.publicKey())
  })

  it('refuses a message signed by a key other than the one it names', () => {
    // Requesting a challenge for someone else's address is allowed -- it is
    // useless, and this is why.
    const victim = Keypair.random()
    const attacker = Keypair.random()
    const challenge = issueFor(victim.publicKey())
    const signed = attacker.signMessage(challenge.message).toString('base64')

    expect(authenticate(challenge, signed)).toBeNull()
  })

  it('refuses a signature over another message this server issued', () => {
    // Both messages are genuine and both name this wallet; the signature
    // still only counts for the one it was made over.
    const wallet = Keypair.random()
    const first = issueFor(wallet.publicKey())
    const second = issueFor(wallet.publicKey())
    const signed = wallet.signMessage(first.message).toString('base64')

    expect(authenticate(second, signed)).toBeNull()
  })
})
