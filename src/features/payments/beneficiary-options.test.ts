import { describe, expect, it } from 'vitest'

import {
  beneficiaryLabel,
  filterRows,
  moveActive,
  pastedAddress,
  rowReason,
} from '@/features/payments/beneficiary-options'
import type { PickerRow } from '@/features/payments/beneficiary-options'

const G_ADDRESS = 'GAK3XILRBYBMBOCZMSLL2CLR6WPQLEIOC6ZCYYPTE4OIAX3PCFFO2YMU'
const C_ADDRESS = 'CD6GY4UUTNPW4TUV7LDL5SELN4BBHJG4KDDT3W6G23DY6XCGM75MULMQ'

const rows: PickerRow[] = [
  { address: G_ADDRESS, name: 'Ada Lovelace', status: 'allowed' },
  { address: C_ADDRESS, name: 'Build Fund', status: 'not-allowed' },
]

describe('filterRows', () => {
  it('keeps every row for an empty search', () => {
    expect(filterRows(rows, '  ')).toEqual(rows)
  })

  it('matches the name, ignoring case', () => {
    expect(filterRows(rows, 'lovel')).toEqual([rows[0]])
  })

  it('matches the address, ignoring case', () => {
    expect(filterRows(rows, 'cd6gy4')).toEqual([rows[1]])
  })

  it('finds nothing for a search that matches no row', () => {
    expect(filterRows(rows, 'zzz')).toEqual([])
  })
})

describe('pastedAddress', () => {
  it('offers a pasted account or contract address that is not a row', () => {
    expect(pastedAddress(` ${G_ADDRESS} `, [])).toBe(G_ADDRESS)
    expect(pastedAddress(C_ADDRESS, [])).toBe(C_ADDRESS)
  })

  it('offers nothing for an address already listed or already added', () => {
    expect(pastedAddress(G_ADDRESS, [G_ADDRESS])).toBeNull()
  })

  it('offers nothing for text that is not a valid address', () => {
    expect(pastedAddress('Ada', [])).toBeNull()
    expect(pastedAddress(`${G_ADDRESS.slice(0, -1)}A`, [])).toBeNull()
  })
})

describe('moveActive', () => {
  it('moves down and up, and stops at both ends', () => {
    expect(moveActive(0, 'ArrowDown', 3)).toBe(1)
    expect(moveActive(2, 'ArrowDown', 3)).toBe(2)
    expect(moveActive(1, 'ArrowUp', 3)).toBe(0)
    expect(moveActive(0, 'ArrowUp', 3)).toBe(0)
  })

  it('enters the list from either end when nothing is active', () => {
    expect(moveActive(-1, 'ArrowDown', 3)).toBe(0)
    expect(moveActive(-1, 'ArrowUp', 3)).toBe(2)
  })

  it('has no active option in an empty list', () => {
    expect(moveActive(0, 'ArrowDown', 0)).toBe(-1)
  })
})

describe('beneficiaryLabel', () => {
  it('uses the name, or the short address when there is none', () => {
    expect(beneficiaryLabel({ address: G_ADDRESS, name: 'Ada' })).toBe('Ada')
    expect(beneficiaryLabel({ address: G_ADDRESS, name: null })).toBe(
      'GAK3…2YMU'
    )
  })
})

describe('rowReason', () => {
  it('gives no reason for a row that can be paid', () => {
    expect(rowReason('allowed')).toBeNull()
  })

  it('says why a row cannot be chosen, failing closed', () => {
    expect(rowReason('not-allowed')).toBe(
      'Not added to this treasury: payments to it are refused.'
    )
    expect(rowReason('unknown')).toBe(
      'Could not check whether this address can be paid.'
    )
    expect(rowReason('checking')).toBe('Checking this address…')
  })
})
