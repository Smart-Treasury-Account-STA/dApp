import { describe, expect, it, vi } from 'vitest'

const ADDRESS = 'GCWFJKLE45TMVZS42TMIYKAORKGBWE74753YPOSCC5ESJR2G2UMBXBDB'

// What kit 1.9.5's `parseError` rejects with: a plain object, not an Error.
const REJECTED = { code: -4, message: 'The user rejected this request.' }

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

const { connectWallet, signAuthEntry, signMessage, signTransaction } =
  await import('./wallet')

const reject = async () => {
  throw REJECTED
}

async function expectReadableError(promise: Promise<unknown>) {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught
  )
  expect(error).toBeInstanceOf(Error)
  expect((error as Error).message).toBe(REJECTED.message)
  expect((error as Error).cause).toBe(REJECTED)
}

describe('wallet kit rejections reach the caller as Errors', () => {
  it('when connecting', async () => {
    kitState.current = { getAddress: reject }
    await expectReadableError(connectWallet())
  })

  it('when signing a transaction, an auth entry or a message', async () => {
    kitState.current = {
      getAddress: async () => ({ address: ADDRESS }),
      signTransaction: reject,
      signAuthEntry: reject,
      signMessage: reject,
    }
    await connectWallet()

    await expectReadableError(signTransaction('envelope', ADDRESS))
    await expectReadableError(signAuthEntry('preimage', ADDRESS))
    await expectReadableError(signMessage('message', ADDRESS))
  })
})
