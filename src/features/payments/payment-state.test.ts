import { describe, expect, it } from 'vitest'

import {
  availableBalance,
  balanceAfter,
  payGate,
  rowAmounts,
  rowsAboveLimit,
  splitTotal,
  sumAmounts,
  summaryRecipients,
  tokenFacts,
  withFieldProblem,
} from '@/features/payments/payment-state'
import type { PayGateInput } from '@/features/payments/payment-state'
import type { ContextRule } from '@/types'

const pending = { status: 'pending' as const, data: undefined }
const failed = { status: 'error' as const, data: undefined }
function ok<T>(data: T) {
  return { status: 'success' as const, data }
}

/** 1.00 of a 7-decimal token (USDC and XLM SACs both have 7). */
const ONE = 10_000_000n
const CENT = 100_000n

const WALLET = 'GWALLET'

function rule(overrides: Partial<ContextRule> = {}): ContextRule {
  return {
    id: 0,
    name: 'default',
    contextType: 'Default',
    signerCount: 1,
    signers: [{ kind: 'delegated', address: WALLET }],
    signerAddresses: [WALLET],
    policyCount: 0,
    ...overrides,
  }
}

function holding(balance: bigint | null, missing = false) {
  return ok({ balance, authorized: balance === null ? null : true, missing })
}

/** A single payment that passes every gate: 1.00 USDC out of 10.00, with a
 * limit of 5.00. Each test breaks one input. */
function single(overrides: Partial<PayGateInput> = {}): PayGateInput {
  return {
    kind: 'transfer',
    mode: 'same',
    walletAddress: WALLET,
    rules: ok([rule()]),
    status: ok({ paused: false, frozen: false }),
    operationAllowed: ok(true),
    symbol: 'USDC',
    rule: ok({ enabled: true, maxSingleTransfer: 5n * ONE }),
    decimals: ok(7),
    recipients: [{ label: 'Ada', status: 'allowed' }],
    amountText: '1',
    holding: holding(10n * ONE),
    ...overrides,
  }
}

function several(overrides: Partial<PayGateInput> = {}): PayGateInput {
  return single({
    kind: 'split',
    recipients: [
      { label: 'Ada', status: 'allowed' },
      { label: 'Grace', status: 'allowed' },
      { label: 'Linus', status: 'allowed' },
    ],
    holding: holding(100n * ONE),
    ...overrides,
  })
}

describe('splitTotal', () => {
  it('cuts each row to the cent and gives the remainder to the last row', () => {
    expect(splitTotal(100n * ONE, 3, 7)).toEqual([
      33n * ONE + 33n * CENT,
      33n * ONE + 33n * CENT,
      33n * ONE + 34n * CENT,
    ])
  })

  it('always adds up to the total exactly', () => {
    const total = 1234n * ONE + 5678901n
    expect(sumAmounts(splitTotal(total, 7, 7))).toBe(total)
  })

  it('splits evenly when there is no remainder', () => {
    expect(splitTotal(900n * ONE, 4, 7)).toEqual([
      225n * ONE,
      225n * ONE,
      225n * ONE,
      225n * ONE,
    ])
  })

  it('gives the whole total to a single row', () => {
    expect(splitTotal(7n * ONE + 1n, 1, 7)).toEqual([7n * ONE + 1n])
  })

  it('leaves rows at zero when the total is below one cent per row', () => {
    expect(splitTotal(2n * CENT, 3, 7)).toEqual([0n, 0n, 2n * CENT])
  })

  it('cuts to the base unit for a token with fewer than two decimals', () => {
    expect(splitTotal(10n, 3, 0)).toEqual([3n, 3n, 4n])
    expect(splitTotal(10n, 3, 1)).toEqual([3n, 3n, 4n])
  })

  it('cuts to the base unit for a token with exactly two decimals', () => {
    expect(splitTotal(100n, 3, 2)).toEqual([33n, 33n, 34n])
  })

  it('returns no rows for no beneficiary', () => {
    expect(splitTotal(100n * ONE, 0, 7)).toEqual([])
  })
})

describe('rowAmounts', () => {
  it('repeats the amount for every row in "same amount each"', () => {
    expect(
      rowAmounts({ mode: 'same', amount: 2n * ONE, count: 3, decimals: 7 })
    ).toEqual([2n * ONE, 2n * ONE, 2n * ONE])
  })

  it('splits the amount in "split a total"', () => {
    expect(
      rowAmounts({ mode: 'split', amount: 100n * ONE, count: 3, decimals: 7 })
    ).toEqual(splitTotal(100n * ONE, 3, 7))
  })
})

describe('rowsAboveLimit', () => {
  it('flags only the rows above the limit, not the one at it', () => {
    expect(rowsAboveLimit([5n * ONE, 5n * ONE + 1n, ONE], 5n * ONE)).toEqual([
      false,
      true,
      false,
    ])
  })
})

describe('availableBalance', () => {
  it('reads the balance in base units', () => {
    expect(availableBalance(holding(3n * ONE))).toEqual({
      kind: 'known',
      units: 3n * ONE,
    })
  })

  it('reads a holder with no balance entry as holding none', () => {
    expect(availableBalance(holding(null, true))).toEqual({
      kind: 'known',
      units: 0n,
    })
  })

  it('never shows a failed read as 0', () => {
    expect(availableBalance(holding(null))).toEqual({ kind: 'unreadable' })
    expect(availableBalance(failed)).toEqual({ kind: 'unreadable' })
  })

  it('waits for the read', () => {
    expect(availableBalance(pending)).toEqual({ kind: 'loading' })
  })
})

describe('balanceAfter', () => {
  it('subtracts the total from a known balance', () => {
    expect(balanceAfter({ kind: 'known', units: 10n * ONE }, 3n * ONE)).toBe(
      7n * ONE
    )
  })

  it('is unknown while the balance or the total is', () => {
    expect(balanceAfter({ kind: 'unreadable' }, ONE)).toBeNull()
    expect(balanceAfter({ kind: 'loading' }, ONE)).toBeNull()
    expect(balanceAfter({ kind: 'known', units: ONE }, null)).toBeNull()
  })
})

describe('tokenFacts', () => {
  it('states the balance and the limit per payment', () => {
    expect(
      tokenFacts({
        holding: holding(1850n * ONE),
        rule: ok({ enabled: true, maxSingleTransfer: 25_000n * ONE }),
        decimals: ok(7),
        per: 'payment',
      })
    ).toEqual({
      available: 'Available 1,850.00',
      limit: 'Limit 25,000.00 per payment',
    })
  })

  it('says "per beneficiary" for several beneficiaries', () => {
    expect(
      tokenFacts({
        holding: holding(ONE),
        rule: ok({ enabled: true, maxSingleTransfer: ONE }),
        decimals: ok(7),
        per: 'beneficiary',
      }).limit
    ).toBe('Limit 1.00 per beneficiary')
  })

  it('shows a missing or disabled rule as not enabled, never as a limit of 0', () => {
    const facts = (value: { enabled: boolean; maxSingleTransfer: bigint }) =>
      tokenFacts({
        holding: holding(ONE),
        rule: ok(value),
        decimals: ok(7),
        per: 'payment',
      }).limit
    expect(facts({ enabled: false, maxSingleTransfer: ONE })).toBe(
      'Not enabled'
    )
    expect(
      tokenFacts({
        holding: holding(ONE),
        rule: ok(null),
        decimals: ok(7),
        per: 'payment',
      }).limit
    ).toBe('Not enabled')
  })

  it('says when a read failed, and never shows it as 0', () => {
    expect(
      tokenFacts({
        holding: holding(null),
        rule: failed,
        decimals: ok(7),
        per: 'payment',
      })
    ).toEqual({
      available: 'Could not read the balance',
      limit: 'Could not read the limit',
    })
  })

  it('waits for the reads and the decimals', () => {
    expect(
      tokenFacts({
        holding: holding(ONE),
        rule: ok({ enabled: true, maxSingleTransfer: ONE }),
        decimals: pending,
        per: 'payment',
      })
    ).toEqual({ available: 'Available …', limit: 'Limit …' })
  })
})

describe('summaryRecipients', () => {
  it('counts the beneficiaries and states the amount each when equal', () => {
    expect(
      summaryRecipients({
        count: 3,
        amounts: [2n * ONE, 2n * ONE, 2n * ONE],
        decimals: 7,
      })
    ).toBe('3 beneficiaries · 2.00 each')
  })

  it('leaves out "each" when the rows differ', () => {
    expect(
      summaryRecipients({
        count: 3,
        amounts: splitTotal(100n * ONE, 3, 7),
        decimals: 7,
      })
    ).toBe('3 beneficiaries')
  })

  it('uses the singular for one beneficiary', () => {
    expect(summaryRecipients({ count: 1, amounts: null, decimals: 7 })).toBe(
      '1 beneficiary'
    )
  })
})

describe('payGate', () => {
  it('lets a payment through when every gate passes', () => {
    expect(payGate(single())).toEqual({ ok: true })
  })

  describe('wallet', () => {
    it('asks for a wallet first', () => {
      expect(payGate(single({ walletAddress: null }))).toEqual({
        ok: false,
        field: 'wallet',
        reason: 'Connect a wallet to pay.',
      })
    })

    it('refuses a wallet that is on no rule of this treasury', () => {
      expect(
        payGate(single({ rules: ok([rule({ signerAddresses: ['GOTHER'] })]) }))
      ).toEqual({
        ok: false,
        field: 'wallet',
        reason: 'This wallet is not a signer of this treasury.',
      })
    })

    it('refuses a wallet whose only rule has expired', () => {
      expect(
        payGate(
          single({ rules: ok([rule({ validUntil: 10 })]), latestLedger: 11 })
        )
      ).toMatchObject({
        ok: false,
        reason: 'This wallet is not a signer of this treasury.',
      })
    })

    it('never reads a failed or pending rules read as "not a signer"', () => {
      expect(payGate(single({ rules: failed }))).toMatchObject({
        reason: 'Could not read who can approve payments for this treasury.',
      })
      expect(payGate(single({ rules: pending }))).toMatchObject({
        reason: 'Checking that this wallet can approve payments…',
      })
    })
  })

  describe('treasury status', () => {
    it('refuses a frozen treasury, frozen winning over paused', () => {
      expect(
        payGate(single({ status: ok({ paused: true, frozen: true }) }))
      ).toEqual({
        ok: false,
        field: 'treasury',
        reason:
          'This treasury is frozen. No payment can leave it until a guardian recovery.',
      })
    })

    it('refuses a paused treasury', () => {
      expect(
        payGate(single({ status: ok({ paused: true, frozen: false }) }))
      ).toMatchObject({
        reason:
          'This treasury is paused. Payments resume once its owner resumes it.',
      })
    })

    it('never reads an unreadable status as active', () => {
      expect(payGate(single({ status: failed }))).toMatchObject({
        reason: "Could not read this treasury's status.",
      })
      expect(payGate(single({ status: pending }))).toMatchObject({
        reason: "Reading this treasury's status…",
      })
    })
  })

  describe('operation', () => {
    it('refuses a single payment while transfers are not enabled', () => {
      expect(payGate(single({ operationAllowed: ok(false) }))).toEqual({
        ok: false,
        field: 'operation',
        reason: "Payments aren't enabled for this treasury.",
      })
    })

    it('names payments to several beneficiaries when splits are not enabled', () => {
      expect(payGate(several({ operationAllowed: ok(false) }))).toMatchObject({
        reason:
          "Payments to several beneficiaries aren't enabled for this treasury.",
      })
    })

    it('never reads a failed operation read as disabled', () => {
      expect(payGate(single({ operationAllowed: failed }))).toMatchObject({
        reason: 'Could not check that payments are enabled.',
      })
    })
  })

  describe('token', () => {
    it('refuses a token with no rule, never reading it as a limit of 0', () => {
      expect(payGate(single({ rule: ok(null) }))).toEqual({
        ok: false,
        field: 'token',
        reason: "USDC payments aren't enabled.",
      })
    })

    it('refuses a token whose rule is disabled', () => {
      expect(
        payGate(
          single({ rule: ok({ enabled: false, maxSingleTransfer: ONE }) })
        )
      ).toMatchObject({ reason: "USDC payments aren't enabled." })
    })

    it('says when the limit could not be read', () => {
      expect(payGate(single({ rule: failed }))).toMatchObject({
        reason: 'Could not read the USDC limit.',
      })
    })
  })

  describe('beneficiaries', () => {
    it('asks for a beneficiary', () => {
      expect(payGate(single({ recipients: [] }))).toEqual({
        ok: false,
        field: 'beneficiaries',
        reason: 'Choose a beneficiary.',
      })
    })

    it('needs at least two beneficiaries for several', () => {
      expect(
        payGate(several({ recipients: [{ label: 'Ada', status: 'allowed' }] }))
      ).toMatchObject({
        reason: 'Add at least 2 beneficiaries, or use Single payment.',
      })
    })

    it('accepts 20 beneficiaries and refuses 21', () => {
      const rows = (count: number) =>
        Array.from({ length: count }, (_, index) => ({
          label: `Row ${index}`,
          status: 'allowed' as const,
        }))
      expect(payGate(several({ recipients: rows(20) }))).toEqual({ ok: true })
      expect(payGate(several({ recipients: rows(21) }))).toMatchObject({
        reason: 'At most 20 beneficiaries per payment.',
      })
    })

    it('refuses a beneficiary the policy does not allow', () => {
      expect(
        payGate(
          single({ recipients: [{ label: 'Ada', status: 'not-allowed' }] })
        )
      ).toMatchObject({ reason: 'Ada is not a beneficiary of this treasury.' })
    })

    it('fails closed on a beneficiary whose check failed or is pending', () => {
      expect(
        payGate(single({ recipients: [{ label: 'Ada', status: 'unknown' }] }))
      ).toMatchObject({ reason: 'Could not check whether Ada can be paid.' })
      expect(
        payGate(single({ recipients: [{ label: 'Ada', status: 'checking' }] }))
      ).toMatchObject({ reason: 'Checking the beneficiaries…' })
    })
  })

  describe('amount', () => {
    it('asks for an amount', () => {
      expect(payGate(single({ amountText: ' ' }))).toEqual({
        ok: false,
        field: 'amount',
        reason: 'Enter an amount.',
      })
    })

    it('passes on the amount field error', () => {
      expect(payGate(single({ amountText: '1.5e3' }))).toMatchObject({
        reason: 'Enter the amount as plain digits, without an exponent.',
      })
    })

    it('reads the grouped amount the field shows after a blur', () => {
      expect(
        payGate(
          single({
            amountText: '1,000.00',
            rule: ok({ enabled: true, maxSingleTransfer: 1000n * ONE }),
            holding: holding(1000n * ONE),
          })
        )
      ).toEqual({ ok: true })
    })

    it('refuses zero', () => {
      expect(payGate(single({ amountText: '0.00' }))).toMatchObject({
        reason: 'Enter an amount above zero.',
      })
    })

    it('waits for the decimals before reading any amount', () => {
      expect(payGate(single({ decimals: pending }))).toMatchObject({
        reason: "Reading USDC's decimals…",
      })
      expect(payGate(single({ decimals: failed }))).toMatchObject({
        reason: "Could not read USDC's decimals, so no amount can be sent.",
      })
    })

    it('accepts an amount exactly at the limit and refuses one unit above', () => {
      expect(payGate(single({ amountText: '5' }))).toEqual({ ok: true })
      expect(payGate(single({ amountText: '5.0000001' }))).toEqual({
        ok: false,
        field: 'amount',
        reason: 'Above the limit of 5.00 USDC per payment.',
      })
    })

    it('applies the limit to each beneficiary, not to the total', () => {
      // 3 x 4.00 = 12.00 in total, above the 5.00 limit, but each row is not.
      expect(payGate(several({ amountText: '4' }))).toEqual({ ok: true })
      expect(payGate(several({ amountText: '5.01' }))).toMatchObject({
        reason: 'Above the limit of 5.00 USDC per beneficiary.',
      })
    })

    it('names the last row when only the remainder crosses the limit', () => {
      // 15.02 / 3 = 5.00, 5.00, 5.02: only Linus is above 5.00.
      expect(
        payGate(several({ mode: 'split', amountText: '15.02' }))
      ).toMatchObject({
        reason:
          'Linus would receive 5.02 USDC, above the limit of 5.00 USDC per beneficiary.',
      })
      expect(payGate(several({ mode: 'split', amountText: '15' }))).toEqual({
        ok: true,
      })
    })

    it('refuses a total too small to give every beneficiary a cent', () => {
      expect(
        payGate(several({ mode: 'split', amountText: '0.02' }))
      ).toMatchObject({
        reason:
          'The total is too small to split: each beneficiary needs at least 0.01 USDC.',
      })
    })
  })

  describe('balance', () => {
    it('accepts a total exactly at the balance and refuses one unit above', () => {
      expect(
        payGate(single({ amountText: '5', holding: holding(5n * ONE) }))
      ).toEqual({ ok: true })
      expect(
        payGate(single({ amountText: '5', holding: holding(5n * ONE - 1n) }))
      ).toEqual({
        ok: false,
        field: 'balance',
        reason: 'Above the available balance of 4.99 USDC.',
      })
    })

    it('compares the total of several beneficiaries with the balance', () => {
      expect(
        payGate(several({ amountText: '4', holding: holding(11n * ONE) }))
      ).toMatchObject({
        reason:
          'The total, 12.00 USDC, is above the available balance of 11.00 USDC.',
      })
    })

    it('never reads a failed balance read as 0', () => {
      expect(payGate(single({ holding: holding(null) }))).toMatchObject({
        reason: 'Could not read the USDC balance.',
      })
      expect(payGate(single({ holding: failed }))).toMatchObject({
        reason: 'Could not read the USDC balance.',
      })
      expect(payGate(single({ holding: pending }))).toMatchObject({
        reason: 'Reading the USDC balance…',
      })
    })

    it('leaves the balance out for a payment that is paid later', () => {
      // A scheduled payment reserves nothing: the balance is checked when
      // it is paid, so neither a low nor an unread balance blocks it.
      expect(
        payGate(
          single({
            amountText: '5',
            holding: holding(ONE),
            checkBalance: false,
          })
        )
      ).toEqual({ ok: true })
      expect(payGate(single({ holding: failed, checkBalance: false }))).toEqual(
        { ok: true }
      )
    })

    it('still applies the limit to a payment that is paid later', () => {
      expect(
        payGate(single({ amountText: '1000000', checkBalance: false }))
      ).toMatchObject({ ok: false, field: 'amount' })
    })

    it("passes on the token's own gate", () => {
      expect(
        payGate(
          single({
            holding: ok({
              balance: 10n * ONE,
              authorized: false,
              missing: false,
            }),
          })
        )
      ).toMatchObject({
        field: 'balance',
        reason:
          'The issuer of USDC requires authorization and has not granted it here yet. No payment of USDC can succeed until the issuer authorizes this address.',
      })
      expect(payGate(single({ holding: holding(0n) }))).toMatchObject({
        reason: 'The balance of USDC is zero, so there is nothing to send.',
      })
    })
  })
})

describe('withFieldProblem', () => {
  it("keeps the payment's own reason first", () => {
    const refused = payGate(single({ walletAddress: null }))
    expect(
      withFieldProblem(refused, { field: 'reference', reason: 'Too long.' })
    ).toBe(refused)
  })

  it('refuses a payment that passes with the form problem', () => {
    expect(
      withFieldProblem(
        { ok: true },
        { field: 'reference', reason: 'A reference is at most 64 characters.' }
      )
    ).toEqual({
      ok: false,
      field: 'reference',
      reason: 'A reference is at most 64 characters.',
    })
  })

  it('lets it through when the form has no problem', () => {
    expect(withFieldProblem({ ok: true }, null)).toEqual({ ok: true })
  })
})
