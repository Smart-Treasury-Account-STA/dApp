import { Networks } from '@stellar/stellar-sdk'
import { describe, expect, it } from 'vitest'

import {
  classifyWalletNetwork,
  describeWalletNetwork,
  walletNetworkMismatchMessage,
} from './walletNetwork'

const MAINNET = Networks.PUBLIC
const TESTNET = Networks.TESTNET

describe('classifyWalletNetwork', () => {
  it('matches when the wallet reports the configured passphrase', () => {
    expect(
      classifyWalletNetwork(
        { network: 'PUBLIC', networkPassphrase: MAINNET },
        MAINNET
      )
    ).toEqual({ kind: 'match' })
  })

  it('reports a mismatch with the passphrase the wallet is on', () => {
    expect(
      classifyWalletNetwork(
        { network: 'TESTNET', networkPassphrase: TESTNET },
        MAINNET
      )
    ).toEqual({ kind: 'mismatch', walletPassphrase: TESTNET })
  })

  it('treats a missing or empty passphrase as unknown, not as a mismatch', () => {
    for (const reported of [
      undefined,
      null,
      {},
      { network: 'TESTNET' },
      { networkPassphrase: '' },
      { networkPassphrase: '   ' },
      { networkPassphrase: 42 },
    ]) {
      expect(classifyWalletNetwork(reported, MAINNET)).toEqual({
        kind: 'unknown',
      })
    }
  })
})

describe('walletNetworkMismatchMessage', () => {
  it('names both networks', () => {
    expect(walletNetworkMismatchMessage(TESTNET, MAINNET)).toBe(
      'Your wallet is on Stellar testnet. Switch it to Stellar mainnet before signing.'
    )
  })

  it('quotes a passphrase it does not know rather than calling it "this network"', () => {
    expect(walletNetworkMismatchMessage('Local Net ; 2026', MAINNET)).toBe(
      'Your wallet is on a custom network ("Local Net ; 2026"). Switch it to Stellar mainnet before signing.'
    )
  })
})

describe('describeWalletNetwork', () => {
  it('shows a blocking banner on a reported mismatch', () => {
    expect(
      describeWalletNetwork(
        { kind: 'mismatch', walletPassphrase: TESTNET },
        MAINNET
      )
    ).toEqual({
      tone: 'block',
      title: 'Wallet on the wrong network',
      message:
        'Your wallet is on Stellar testnet. Switch it to Stellar mainnet before signing. Signing is blocked until it matches.',
    })
  })

  it('shows a quiet note when the wallet cannot say which network it is on', () => {
    expect(describeWalletNetwork({ kind: 'unknown' }, MAINNET)).toEqual({
      tone: 'notice',
      title: 'Wallet network unknown',
      message:
        'This wallet does not report its network. Check that it is set to Stellar mainnet: every signature here is bound to that network, so one made on another network is rejected instead of being used.',
    })
  })

  it('says nothing when the networks match', () => {
    expect(describeWalletNetwork({ kind: 'match' }, MAINNET)).toBeNull()
  })
})
