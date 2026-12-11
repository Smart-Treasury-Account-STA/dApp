import { Networks } from '@stellar/stellar-sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The vitest environment configures testnet (vitest.config.ts), so a wallet
// reporting mainnet is the mismatch here.
const ADDRESS = 'GCWFJKLE45TMVZS42TMIYKAORKGBWE74753YPOSCC5ESJR2G2UMBXBDB'

type FakeKit = {
  getAddress: () => Promise<{ address: string }>
  getNetwork?: () => Promise<{ network: string; networkPassphrase: string }>
  signTransaction: ReturnType<typeof vi.fn>
  signAuthEntry: ReturnType<typeof vi.fn>
  signMessage: ReturnType<typeof vi.fn>
}

const kitState = vi.hoisted(() => ({ current: null as unknown }))

vi.mock('@creit.tech/stellar-wallets-kit', () => {
  class Module {}
  return {
    StellarWalletsKit: class {
      constructor() {
        return kitState.current as object
      }
    },
    FREIGHTER_ID: 'freighter',
    FreighterModule: Module,
    xBullModule: Module,
    AlbedoModule: Module,
    LobstrModule: Module,
    RabetModule: Module,
    HanaModule: Module,
    KleverModule: Module,
  }
})

const {
  connectWallet,
  readWalletNetwork,
  signAuthEntry,
  signMessage,
  signTransaction,
} = await import('./wallet')

function fakeKit(getNetwork?: FakeKit['getNetwork']): FakeKit {
  return {
    getAddress: async () => ({ address: ADDRESS }),
    ...(getNetwork ? { getNetwork } : {}),
    signTransaction: vi.fn(async () => ({ signedTxXdr: 'signed-xdr' })),
    signAuthEntry: vi.fn(async () => ({ signedAuthEntry: 'c2ln' })),
    signMessage: vi.fn(async () => ({ signedMessage: 'c2ln' })),
  }
}

async function connect(kit: FakeKit) {
  kitState.current = kit
  await connectWallet()
  return kit
}

const reportsMainnet = async () => ({
  network: 'PUBLIC',
  networkPassphrase: Networks.PUBLIC,
})
const reportsTestnet = async () => ({
  network: 'TESTNET',
  networkPassphrase: Networks.TESTNET,
})

const MISMATCH =
  'Your wallet is on Stellar mainnet. Switch it to Stellar testnet before signing.'

beforeEach(() => {
  kitState.current = null
})

describe('signing on a wallet that reports another network', () => {
  it('refuses to sign a transaction, and never asks the wallet', async () => {
    const kit = await connect(fakeKit(reportsMainnet))

    await expect(signTransaction('xdr', ADDRESS)).rejects.toThrow(MISMATCH)
    expect(kit.signTransaction).not.toHaveBeenCalled()
  })

  it('refuses to sign an authorization entry', async () => {
    const kit = await connect(fakeKit(reportsMainnet))

    await expect(signAuthEntry('preimage', ADDRESS)).rejects.toThrow(MISMATCH)
    expect(kit.signAuthEntry).not.toHaveBeenCalled()
  })

  it('refuses to sign a message', async () => {
    const kit = await connect(fakeKit(reportsMainnet))

    await expect(signMessage('hello', ADDRESS)).rejects.toThrow(MISMATCH)
    expect(kit.signMessage).not.toHaveBeenCalled()
  })
})

describe('signing on a wallet whose network is right or unknown', () => {
  it('signs when the wallet reports the configured network', async () => {
    const kit = await connect(fakeKit(reportsTestnet))

    await expect(signTransaction('xdr', ADDRESS)).resolves.toEqual({
      xdr: 'signed-xdr',
      signerAddress: undefined,
    })
    expect(kit.signTransaction).toHaveBeenCalledOnce()
  })

  it('signs when getNetwork throws, as five of the kit modules do', async () => {
    // xBull's module throws a plain object, not an Error.
    const kit = await connect(
      fakeKit(async () => {
        throw { code: -3, message: 'xBull does not support "getNetwork"' }
      })
    )

    await signTransaction('xdr', ADDRESS)
    expect(kit.signTransaction).toHaveBeenCalledOnce()
  })

  it('signs when the kit has no getNetwork at all', async () => {
    const kit = await connect(fakeKit())

    await signAuthEntry('preimage', ADDRESS)
    expect(kit.signAuthEntry).toHaveBeenCalledOnce()
  })
})

describe('a wallet that never answers getNetwork', () => {
  // Freighter's getNetwork posts a message to the extension with no timeout
  // of its own; an extension that never replies must not hang signing.
  afterEach(() => {
    vi.useRealTimers()
  })

  it('reads as unknown after a short wait, and signing goes ahead', async () => {
    const kit = await connect(fakeKit(() => new Promise(() => {})))
    vi.useFakeTimers()

    const signed = signTransaction('xdr', ADDRESS)
    await vi.advanceTimersByTimeAsync(2_000)

    await expect(signed).resolves.toMatchObject({ xdr: 'signed-xdr' })
    expect(kit.signTransaction).toHaveBeenCalledOnce()
  })
})

describe('readWalletNetwork', () => {
  it('reports the mismatch for the banner', async () => {
    await connect(fakeKit(reportsMainnet))

    await expect(readWalletNetwork()).resolves.toEqual({
      kind: 'mismatch',
      walletPassphrase: Networks.PUBLIC,
    })
  })

  it('reports unknown when the wallet cannot say', async () => {
    await connect(
      fakeKit(async () => {
        throw new Error('not supported')
      })
    )

    await expect(readWalletNetwork()).resolves.toEqual({ kind: 'unknown' })
  })
})
