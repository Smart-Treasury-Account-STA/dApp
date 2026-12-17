import { describe, expect, it } from 'vitest'

import { walletCanSignIn } from './walletCapabilities'

describe('walletCanSignIn', () => {
  it.each(['albedo', 'lobstr', 'rabet'])('is false for %s', (id) => {
    expect(walletCanSignIn(id)).toBe(false)
  })

  it.each(['freighter', 'xbull', 'hana', 'klever'])('is true for %s', (id) => {
    expect(walletCanSignIn(id)).toBe(true)
  })

  it('is true when no wallet is selected yet', () => {
    expect(walletCanSignIn(null)).toBe(true)
  })
})
