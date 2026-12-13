import { describe, expect, it } from 'vitest'

import { offeredWallets } from '@/lib/shell'

import { WALLET_LOGOS } from './walletLogos'

describe('WALLET_LOGOS', () => {
  it('has a logo for every wallet the chooser offers, and no others', () => {
    const offered = offeredWallets().map(({ id }) => id)
    expect(Object.keys(WALLET_LOGOS).sort()).toEqual([...offered].sort())
    for (const id of offered) expect(WALLET_LOGOS[id]).toBeTruthy()
  })
})
