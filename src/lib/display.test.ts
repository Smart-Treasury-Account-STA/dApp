import { Networks } from '@stellar/stellar-sdk'
import { describe, expect, it } from 'vitest'

import { STELLAR_CONFIG } from '@/config'

import {
  explorerUrl,
  formatExactTokenAmount,
  formatTokenAmount,
  networkLabel,
  shortAddress,
  treasuryStatus,
  walletApprovalCountLabel,
  walletApprovalsLabel,
} from './display'

const CONTRACT = 'CD6GY4UUTNPW4TUV7LDL5SELN4BBHJG4KDDT3W6G23DY6XCGM75MULMQ'
const ACCOUNT = 'GAK3XILRBYBMBOCZMSLL2CLR6WPQLEIOC6ZCYYPTE4OIAX3PCFFO2YMU'

describe('shortAddress', () => {
  it('keeps the first and last four characters around an ellipsis', () => {
    expect(shortAddress('GB2KQ7VZ4MHNR3XWDP6TQ2L8MEQ4T')).toBe('GB2K…EQ4T')
    expect(shortAddress(CONTRACT)).toBe('CD6G…ULMQ')
  })

  it('returns a string of nine characters or fewer as is', () => {
    expect(shortAddress('GB2K…EQ4T')).toBe('GB2K…EQ4T')
    expect(shortAddress('ABCDEFGHI')).toBe('ABCDEFGHI')
    expect(shortAddress('')).toBe('')
  })
})

describe('formatExactTokenAmount', () => {
  it('prints an amount at the cent as the new screens do', () => {
    expect(formatExactTokenAmount(100_000_000_000n, 7)).toBe('10,000.00')
    expect(formatExactTokenAmount(55_000_000n, 7)).toBe('5.50')
    expect(formatExactTokenAmount(0n, 7)).toBe('0.00')
  })

  it('keeps every digit past the cent, never cutting what is signed', () => {
    // A cap of 0.005 USDC must not be confirmed as 0.00.
    expect(formatExactTokenAmount(50_000n, 7)).toBe('0.005')
    expect(formatExactTokenAmount(12_345_678_901n, 7)).toBe('1,234.5678901')
    expect(formatExactTokenAmount(1n, 7)).toBe('0.0000001')
  })

  it('follows the asset decimals', () => {
    expect(formatExactTokenAmount(15n, 1)).toBe('1.5')
    expect(formatExactTokenAmount(1_234n, 0)).toBe('1,234')
  })
})

describe('networkLabel', () => {
  it('names mainnet and testnet from their passphrases', () => {
    expect(networkLabel(Networks.PUBLIC)).toBe('Stellar Mainnet')
    expect(networkLabel(Networks.TESTNET)).toBe('Stellar Testnet')
  })

  it('never names any other network mainnet or testnet', () => {
    expect(networkLabel(Networks.FUTURENET)).toBe('Stellar')
    expect(networkLabel('Standalone Network ; February 2017')).toBe('Stellar')
  })
})

describe('explorerUrl', () => {
  it('builds contract, account and transaction links on the configured explorer', () => {
    const base = STELLAR_CONFIG.explorerBaseUrl
    expect(explorerUrl('contract', CONTRACT)).toBe(
      `${base}/contract/${CONTRACT}`
    )
    expect(explorerUrl('contract', CONTRACT)).toMatch(
      new RegExp(`/contract/${CONTRACT}$`)
    )
    expect(explorerUrl('account', ACCOUNT)).toBe(`${base}/account/${ACCOUNT}`)
    expect(explorerUrl('tx', 'abc123')).toBe(`${base}/tx/abc123`)
  })
})

describe('treasuryStatus', () => {
  it('reads an unpaused, unfrozen treasury as active', () => {
    expect(treasuryStatus({ paused: false, frozen: false })).toEqual({
      label: 'Active',
      tone: 'success',
    })
  })

  it('reads a paused treasury as paused', () => {
    expect(treasuryStatus({ paused: true, frozen: false })).toEqual({
      label: 'Paused',
      tone: 'warning',
    })
  })

  it('lets frozen win over paused', () => {
    expect(treasuryStatus({ paused: true, frozen: true })).toEqual({
      label: 'Frozen',
      tone: 'danger',
    })
    expect(treasuryStatus({ paused: false, frozen: true }).label).toBe('Frozen')
  })
})

describe('formatTokenAmount', () => {
  it('groups thousands and shows at least two decimals', () => {
    expect(formatTokenAmount(18_500_000_000n, 7)).toBe('1,850.00')
    expect(formatTokenAmount(48_125_000_000n, 7)).toBe('4,812.50')
    expect(formatTokenAmount(500_000_000n, 7)).toBe('50.00')
    expect(formatTokenAmount(250_000_000_000_000n, 7)).toBe('25,000,000.00')
    expect(formatTokenAmount(0n, 7)).toBe('0.00')
  })

  it('rounds down to the cent, never up', () => {
    // The testnet card that showed 0.11111 USDC and 1.1111111 XLM.
    expect(formatTokenAmount(1_111_100n, 7)).toBe('0.11')
    expect(formatTokenAmount(11_111_111n, 7)).toBe('1.11')
    expect(formatTokenAmount(19_999_999n, 7)).toBe('1.99')
    expect(formatTokenAmount(1n, 7)).toBe('0.00')
  })

  it('follows the asset decimals rather than assuming seven', () => {
    expect(formatTokenAmount(1_000_000n, 6)).toBe('1.00')
    expect(formatTokenAmount(1_239_999n, 6)).toBe('1.23')
    expect(formatTokenAmount(15n, 1)).toBe('1.5')
    expect(formatTokenAmount(10n, 1)).toBe('1.0')
    expect(formatTokenAmount(1_234n, 0)).toBe('1,234')
  })

  it('handles amounts past the float range exactly', () => {
    expect(formatTokenAmount(123_456_789_012_345_678_901_234_567n, 7)).toBe(
      '12,345,678,901,234,567,890.12'
    )
  })

  it('keeps the sign of a negative amount, cutting toward zero', () => {
    expect(formatTokenAmount(-12_000_000_000n, 7)).toBe('-1,200.00')
    expect(formatTokenAmount(-19_999_999n, 7)).toBe('-1.99')
    expect(formatTokenAmount(-1n, 7)).toBe('0.00')
  })
})

describe('walletApprovalCountLabel', () => {
  it('words a count of approvals known before the operations are built', () => {
    expect(walletApprovalCountLabel(1)).toBe('1 wallet approval')
    expect(walletApprovalCountLabel(2)).toBe('2 wallet approvals')
  })
})

describe('walletApprovalsLabel', () => {
  const op = { strategy: 'source-account' as const }

  it('counts one wallet approval per operation submitted', () => {
    expect(walletApprovalsLabel([op])).toBe('1 wallet approval')
    expect(walletApprovalsLabel([op, op])).toBe('2 wallet approvals')
  })

  it('counts none for nothing to sign', () => {
    expect(walletApprovalsLabel([])).toBe('0 wallet approvals')
  })
})
