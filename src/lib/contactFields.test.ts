import { describe, expect, it } from 'vitest'

import {
  DISPLAY_NAME_MAX,
  isContactAddress,
  normalizeDisplayName,
} from '@/lib/contactFields'

const G = 'GCWFJKLE45TMVZS42TMIYKAORKGBWE74753YPOSCC5ESJR2G2UMBXBDB'
const C = 'CD6GY4UUTNPW4TUV7LDL5SELN4BBHJG4KDDT3W6G23DY6XCGM75MULMQ'

describe('normalizeDisplayName', () => {
  it('trims surrounding whitespace', () => {
    expect(normalizeDisplayName('  Acme Payroll ')).toBe('Acme Payroll')
  })

  it('rejects empty and whitespace-only names', () => {
    expect(() => normalizeDisplayName('')).toThrow(
      'Name must be 1 to 64 characters.'
    )
    expect(() => normalizeDisplayName('   ')).toThrow(
      'Name must be 1 to 64 characters.'
    )
  })

  it('rejects names over the limit and accepts the limit itself', () => {
    expect(DISPLAY_NAME_MAX).toBe(64)
    expect(() => normalizeDisplayName('a'.repeat(65))).toThrow(
      'Name must be 1 to 64 characters.'
    )
    expect(normalizeDisplayName('a'.repeat(64))).toHaveLength(64)
  })
})

describe('isContactAddress', () => {
  it('accepts a G account and a C contract strkey', () => {
    expect(isContactAddress(G)).toBe(true)
    expect(isContactAddress(C)).toBe(true)
  })

  it('rejects a lower-cased strkey and the empty string', () => {
    expect(isContactAddress(G.toLowerCase())).toBe(false)
    expect(isContactAddress('')).toBe(false)
  })
})
