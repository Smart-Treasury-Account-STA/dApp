import { describe, expect, it } from 'vitest'

import {
  FEE_ALLOWANCE_STROOPS,
  depositGate,
  describeDepositError,
  walletHoldingNote,
  xlmMinimumBalance,
  xlmSpendable,
} from '@/features/overview/deposit-state'
import type {
  NativeAccount,
  WalletHolding,
} from '@/features/overview/deposit-state'

const XLM = 10_000_000n

const account: NativeAccount = {
  balance: 100n * XLM,
  numSubEntries: 3,
  numSponsoring: 0,
  numSponsored: 0,
  sellingLiabilities: 0n,
  baseReserve: 5_000_000n,
}

describe('xlmMinimumBalance', () => {
  it('reserves two base reserves plus one per subentry', () => {
    expect(xlmMinimumBalance(account)).toBe(25_000_000n)
  })

  it('counts sponsoring and not what others sponsor', () => {
    expect(
      xlmMinimumBalance({ ...account, numSponsoring: 2, numSponsored: 1 })
    ).toBe(30_000_000n)
  })
})

describe('xlmSpendable', () => {
  it('keeps the reserve, the selling liabilities and the fee allowance back', () => {
    expect(FEE_ALLOWANCE_STROOPS).toBe(XLM)
    expect(xlmSpendable({ ...account, sellingLiabilities: 5n * XLM })).toBe(
      100n * XLM - 25_000_000n - 5n * XLM - XLM
    )
  })

  it('never goes below zero', () => {
    expect(xlmSpendable({ ...account, balance: 3n * XLM })).toBe(0n)
  })
})

const usdc = { symbol: 'USDC', decimals: 7 }
const known = (balance: bigint, spendable = balance): WalletHolding => ({
  kind: 'known',
  balance,
  spendable,
})

describe('depositGate', () => {
  it('reads a grouped amount into base units', () => {
    expect(
      depositGate({ text: '1,000.50', unit: usdc, holding: known(2000n * XLM) })
    ).toEqual({ ok: true, units: 10_005_000_000n, problem: null })
  })

  it('waits for an amount without a problem', () => {
    expect(depositGate({ text: ' ', unit: usdc, holding: known(XLM) })).toEqual(
      { ok: false, units: null, problem: null }
    )
  })

  it('refuses zero', () => {
    expect(
      depositGate({ text: '0', unit: usdc, holding: known(XLM) }).problem
    ).toBe('Enter an amount greater than zero.')
  })

  it('accepts exactly what can be sent', () => {
    expect(depositGate({ text: '1', unit: usdc, holding: known(XLM) }).ok).toBe(
      true
    )
  })

  it('refuses one unit more than the wallet holds', () => {
    expect(
      depositGate({
        text: '1.0000001',
        unit: usdc,
        holding: known(XLM),
      }).problem
    ).toBe('More than your wallet holds: 1.00 USDC.')
  })

  it('states the XLM kept back for the reserve and fees', () => {
    expect(
      depositGate({
        text: '99',
        unit: { symbol: 'XLM', decimals: 7 },
        holding: known(100n * XLM, 965_000_000n),
      }).problem
    ).toBe(
      'You can deposit up to 96.50 XLM: the rest stays in your wallet for the network’s minimum reserve and fees.'
    )
  })

  it('refuses while the wallet balance is not read', () => {
    expect(
      depositGate({ text: '1', unit: usdc, holding: { kind: 'loading' } })
    ).toEqual({ ok: false, units: null, problem: null })
    expect(
      depositGate({ text: '1', unit: usdc, holding: { kind: 'unreadable' } }).ok
    ).toBe(false)
  })

  it('refuses a wallet without the trustline', () => {
    expect(
      depositGate({
        text: '1',
        unit: usdc,
        holding: { kind: 'no-trustline' },
      }).ok
    ).toBe(false)
  })
})

describe('walletHoldingNote', () => {
  it('shows the balance in the wallet', () => {
    expect(walletHoldingNote(known(1234n * XLM), usdc)).toBe(
      'In your wallet: 1,234.00 USDC'
    )
  })

  it('says plainly there is no trustline', () => {
    expect(walletHoldingNote({ kind: 'no-trustline' }, usdc)).toBe(
      'Your wallet has no USDC trustline, so it holds no USDC. Add the trustline in your wallet first.'
    )
  })

  it('says when the balance could not be read', () => {
    expect(walletHoldingNote({ kind: 'unreadable' }, usdc)).toBe(
      'Could not read your wallet’s USDC balance.'
    )
  })
})

describe('describeDepositError', () => {
  it('words the token’s balance refusal as the wallet’s', () => {
    expect(
      describeDepositError(new Error('HostError: Error(Contract, #10)'))
    ).toBe('Your wallet’s balance of this token is too low for this deposit.')
  })

  it('words a missing trustline as the wallet’s', () => {
    expect(
      describeDepositError(new Error('HostError: Error(Contract, #13)'))
    ).toBe('Your wallet has no trustline for this token.')
  })

  it('words an unauthorized trustline as the wallet’s', () => {
    expect(
      describeDepositError(new Error('HostError: Error(Contract, #11)'))
    ).toBe(
      'Your wallet’s trustline for this token is not authorized by its issuer.'
    )
  })

  it('leaves any other failure to the usual wording', () => {
    expect(describeDepositError(new Error('User declined'))).toBe(
      'User declined'
    )
  })
})
