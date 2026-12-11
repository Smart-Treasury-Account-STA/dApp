import { describe, expect, it } from 'vitest'

import {
  assetSymbolLabel,
  assetUnitProblem,
  describeAmount,
  formatAmount,
  parseAmount,
  readAmountField,
  readDecimals,
  resolveAssetUnit,
} from './amount'

const I128_MAX = (1n << 127n) - 1n

describe('parseAmount', () => {
  it('scales a decimal amount into base units', () => {
    expect(parseAmount('5.5', 7)).toBe(55_000_000n)
  })

  it('reads a whole amount as whole tokens, not base units', () => {
    // Before F7 a typed "5000000" was sent as 5,000,000 stroops (0.5 XLM).
    // It now means five million tokens; the field shows the unit to match.
    expect(parseAmount('5000000', 7)).toBe(50_000_000_000_000n)
  })

  it('accepts exactly `decimals` fractional digits', () => {
    expect(parseAmount('0.0000001', 7)).toBe(1n)
  })

  it('rejects one fractional digit more than the asset has', () => {
    expect(() => parseAmount('0.00000001', 7)).toThrow(
      'This asset has 7 decimal places. Use at most 7 digits after the point.'
    )
  })

  it('takes whole numbers only when the asset has no decimals', () => {
    expect(parseAmount('42', 0)).toBe(42n)
    expect(() => parseAmount('4.2', 0)).toThrow(
      'This asset has no decimal places. Enter a whole number.'
    )
  })

  it('accepts a bare leading or trailing point', () => {
    expect(parseAmount('.5', 7)).toBe(5_000_000n)
    expect(parseAmount('5.', 7)).toBe(50_000_000n)
  })

  it('ignores surrounding whitespace', () => {
    expect(parseAmount('  1.25 ', 2)).toBe(125n)
  })

  it('rejects empty input', () => {
    expect(() => parseAmount('', 7)).toThrow('Enter an amount.')
    expect(() => parseAmount('   ', 7)).toThrow('Enter an amount.')
    expect(() => parseAmount('.', 7)).toThrow('Enter an amount.')
  })

  it('rejects a sign', () => {
    expect(() => parseAmount('-1', 7)).toThrow(
      'Enter the amount without a sign.'
    )
    expect(() => parseAmount('+1', 7)).toThrow(
      'Enter the amount without a sign.'
    )
  })

  it('rejects an exponent', () => {
    for (const input of ['1e7', '1E7', '1e-7']) {
      expect(() => parseAmount(input, 7)).toThrow(
        'Enter the amount as plain digits, without an exponent.'
      )
    }
  })

  it('rejects thousands separators rather than guessing what they mean', () => {
    // "1,5" is 1.5 in much of Europe and 15 elsewhere.
    for (const input of ['1,000', '1,5', '1 000', '1_000', "1'000"]) {
      expect(() => parseAmount(input, 7)).toThrow(
        'Enter the amount without separators. Use one point for decimals.'
      )
    }
  })

  it('rejects anything else that is not a decimal number', () => {
    for (const input of ['abc', '1.2.3', '0x10', 'Infinity', 'NaN']) {
      expect(() => parseAmount(input, 7)).toThrow(
        'Enter the amount as digits, with at most one decimal point.'
      )
    }
  })

  it('accepts the largest i128 and rejects one more', () => {
    expect(parseAmount(I128_MAX.toString(), 0)).toBe(I128_MAX)
    expect(() => parseAmount((I128_MAX + 1n).toString(), 0)).toThrow(
      'That amount is too large for a token transfer.'
    )
  })

  it('refuses a decimals value no token can have', () => {
    expect(() => parseAmount('1', -1)).toThrow(/decimals/)
    expect(() => parseAmount('1', 1.5)).toThrow(/decimals/)
  })
})

describe('formatAmount', () => {
  it('formats base units as a decimal amount, trimming trailing zeros', () => {
    expect(formatAmount(55_000_000n, 7)).toBe('5.5')
  })

  it('drops the point for a whole amount', () => {
    expect(formatAmount(50_000_000n, 7)).toBe('5')
    expect(formatAmount(0n, 7)).toBe('0')
  })

  it('keeps leading fractional zeros', () => {
    expect(formatAmount(1n, 7)).toBe('0.0000001')
  })

  it('passes base units through when the asset has no decimals', () => {
    expect(formatAmount(42n, 0)).toBe('42')
  })

  it('keeps a negative sign', () => {
    expect(formatAmount(-15_000_000n, 7)).toBe('-1.5')
  })

  it('round-trips with parseAmount', () => {
    for (const units of [1n, 10n, 55_000_000n, 123_456_789n, I128_MAX]) {
      expect(parseAmount(formatAmount(units, 7), 7)).toBe(units)
    }
  })
})

describe('describeAmount', () => {
  it('shows the amount, its unit and the base units the contract receives', () => {
    expect(describeAmount(55_000_000n, { decimals: 7, symbol: 'XLM' })).toBe(
      '5.5 XLM (55000000 units)'
    )
  })
})

describe('readDecimals', () => {
  it("accepts a token's decimals() reply", () => {
    expect(readDecimals(7)).toBe(7)
    expect(readDecimals(0)).toBe(0)
  })

  it('refuses a reply it cannot use, rather than assuming 7', () => {
    for (const reply of [null, undefined, '7', -1, 7.5, 39, Number.NaN]) {
      expect(() => readDecimals(reply)).toThrow(
        "The asset contract's decimals() reply is not usable."
      )
    }
  })
})

describe('assetSymbolLabel', () => {
  it('names the native asset XLM, which its contract calls "native"', () => {
    expect(assetSymbolLabel('native')).toBe('XLM')
  })

  it("uses a classic asset's own code", () => {
    expect(assetSymbolLabel('USDC')).toBe('USDC')
  })

  it('returns null for an unusable reply, so the caller can fall back', () => {
    expect(assetSymbolLabel('')).toBeNull()
    expect(assetSymbolLabel(null)).toBeNull()
    expect(assetSymbolLabel(42)).toBeNull()
  })
})

describe('readAmountField', () => {
  it('sends exactly what the field shows', () => {
    expect(readAmountField('5.5', 7)).toEqual({
      units: '55000000',
      error: null,
    })
  })

  it('sends nothing while the text does not parse, never a stale value', () => {
    expect(readAmountField('5.5.', 7)).toEqual({
      units: '',
      error: 'Enter the amount as digits, with at most one decimal point.',
    })
  })

  it("sends nothing while the asset's decimals are unknown", () => {
    expect(readAmountField('5.5', null).units).toBe('')
  })

  it('re-reads the same text when the asset, and so its decimals, change', () => {
    // The text the operator sees stays put; the base units follow it. The
    // old units are never reinterpreted under the new asset's decimals.
    expect(readAmountField('5.5', 7).units).toBe('55000000')
    expect(readAmountField('5.5', 2).units).toBe('550')
  })

  it('treats an empty field as no amount, without an error to shout', () => {
    expect(readAmountField('', 7)).toEqual({ units: '', error: null })
  })
})

describe('resolveAssetUnit', () => {
  const ASSET = 'CCOUVA654JH2V6B7LNTKHJP5DF3QA553RS2IIWXSGPDFH2N3QILIVU5L'

  it('is ready once the decimals are read, labelled by the symbol', () => {
    expect(resolveAssetUnit(ASSET, { data: 7, isError: false }, 'STA')).toEqual(
      {
        state: { status: 'ready', unit: { decimals: 7, symbol: 'STA' } },
        label: 'STA',
      }
    )
  })

  it('falls back to the shortened contract id when the token has no symbol', () => {
    const resolved = resolveAssetUnit(ASSET, { data: 7, isError: false }, null)

    expect(resolved.label).toBe('CCOU...IVU5L')
    expect(resolved.state).toEqual({
      status: 'ready',
      unit: { decimals: 7, symbol: 'CCOU...IVU5L' },
    })
  })

  it('is unreadable, not ready, when decimals() failed', () => {
    expect(
      resolveAssetUnit(ASSET, { data: undefined, isError: true }, 'STA').state
    ).toEqual({ status: 'unreadable' })
  })

  it('is loading while decimals() has not answered', () => {
    expect(
      resolveAssetUnit(ASSET, { data: undefined, isError: false }, undefined)
        .state
    ).toEqual({ status: 'loading' })
  })

  it('is invalid while the asset is not a contract address', () => {
    expect(
      resolveAssetUnit('CCOU', { data: undefined, isError: false }, undefined)
    ).toEqual({ state: { status: 'invalid' }, label: '' })
  })
})

describe('assetUnitProblem', () => {
  it('blocks with a reason until the decimals are known', () => {
    expect(assetUnitProblem({ status: 'unreadable' })).toBe(
      "Could not read this asset's decimals, so the amount cannot be converted to base units. Submission is blocked until they can be read."
    )
    expect(assetUnitProblem({ status: 'loading' })).toBe(
      "Reading this asset's decimals…"
    )
    expect(assetUnitProblem({ status: 'invalid' })).toBe(
      'Enter a valid asset contract address (C…) first.'
    )
  })

  it('has nothing to say once the unit is known', () => {
    expect(
      assetUnitProblem({
        status: 'ready',
        unit: { decimals: 7, symbol: 'XLM' },
      })
    ).toBeNull()
  })
})
