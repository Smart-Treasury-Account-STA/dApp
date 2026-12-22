import { describe, expect, it } from 'vitest'

import {
  CONNECTED_WALLET_KEY,
  forgetConnectedWallet,
  readRestorableWallet,
  rememberConnectedWallet,
} from '@/lib/walletRestore'
import type { WalletStorage } from '@/lib/walletRestore'

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial))
  const storage: WalletStorage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value)
    },
    removeItem: (key) => {
      values.delete(key)
    },
  }
  return { storage, values }
}

/** Storage that refuses every call, as a browser with storage blocked does. */
const blockedStorage: WalletStorage = {
  getItem: () => {
    throw new Error('SecurityError')
  },
  setItem: () => {
    throw new Error('QuotaExceededError')
  },
  removeItem: () => {
    throw new Error('SecurityError')
  },
}

describe('readRestorableWallet', () => {
  it('restores Freighter, whose address can be read without a popup', () => {
    const { storage } = memoryStorage({ [CONNECTED_WALLET_KEY]: 'freighter' })
    expect(readRestorableWallet(storage)).toBe('freighter')
  })

  it.each(['xbull', 'albedo', 'lobstr', 'rabet', 'hana', 'klever'])(
    'never restores %s, whose address read can open a window',
    (walletId) => {
      const { storage } = memoryStorage({ [CONNECTED_WALLET_KEY]: walletId })
      expect(readRestorableWallet(storage)).toBeNull()
    }
  )

  it('restores nothing when no wallet was remembered', () => {
    expect(readRestorableWallet(memoryStorage().storage)).toBeNull()
  })

  it('restores nothing from a value that is not exactly a wallet id', () => {
    for (const value of ['', ' freighter', 'Freighter', 'freighter\n', '{}']) {
      const { storage } = memoryStorage({ [CONNECTED_WALLET_KEY]: value })
      expect(readRestorableWallet(storage)).toBeNull()
    }
  })

  it('restores nothing when storage is unavailable or refuses the read', () => {
    expect(readRestorableWallet(null)).toBeNull()
    expect(readRestorableWallet(blockedStorage)).toBeNull()
  })
})

describe('rememberConnectedWallet', () => {
  it('stores the wallet id under its key', () => {
    const { storage, values } = memoryStorage()
    rememberConnectedWallet(storage, 'xbull')
    expect(values.get(CONNECTED_WALLET_KEY)).toBe('xbull')
  })

  it('does not throw when storage refuses the write', () => {
    expect(() =>
      rememberConnectedWallet(blockedStorage, 'freighter')
    ).not.toThrow()
    expect(() => rememberConnectedWallet(null, 'freighter')).not.toThrow()
  })
})

describe('forgetConnectedWallet', () => {
  it('removes the remembered wallet', () => {
    const { storage, values } = memoryStorage({
      [CONNECTED_WALLET_KEY]: 'freighter',
    })
    forgetConnectedWallet(storage)
    expect(values.has(CONNECTED_WALLET_KEY)).toBe(false)
  })

  it('does not throw when storage refuses the removal', () => {
    expect(() => forgetConnectedWallet(blockedStorage)).not.toThrow()
    expect(() => forgetConnectedWallet(null)).not.toThrow()
  })
})
