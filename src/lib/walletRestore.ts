/**
 * Which wallet to reconnect after a reload, kept in localStorage.
 *
 * The connected wallet's id is stored on a successful connect and removed on
 * an explicit Disconnect. On load, only a wallet whose address can be read
 * without opening anything is reconnected: no read that is not a user action
 * may open a wallet window (see `getConnectedAddress` in `wallet.ts`).
 *
 * That is Freighter alone in kit 1.9.5. Its `getAddress` honours
 * `skipRequestAccess` and then asks the extension for the address of an
 * origin it already allowed, which answers empty rather than prompting.
 * None of the six others takes that flag: xBull opens its bridge window,
 * Albedo its popup, Rabet calls `connect()`, and LOBSTR, Hana and Klever ask
 * their extension for the key, which may prompt.
 */

export const CONNECTED_WALLET_KEY = 'sta:connected-wallet'

const SILENTLY_RESTORABLE = ['freighter'] as const

type RestorableWalletId = (typeof SILENTLY_RESTORABLE)[number]

/** The part of `Storage` this module uses; null where there is none. */
export type WalletStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

function isRestorable(value: string | null): value is RestorableWalletId {
  return SILENTLY_RESTORABLE.some((walletId) => walletId === value)
}

/** The browser's localStorage, or null when the browser refuses access. */
export function browserWalletStorage(): WalletStorage | null {
  try {
    return window.localStorage
  } catch {
    return null
  }
}

/**
 * The wallet to reconnect silently, or null: nothing stored, a wallet that
 * cannot be read without a window, or storage that refuses the read. The
 * stored value must be exactly a wallet id; anything else restores nothing.
 */
export function readRestorableWallet(
  storage: WalletStorage | null
): RestorableWalletId | null {
  try {
    const stored = storage?.getItem(CONNECTED_WALLET_KEY) ?? null
    return isRestorable(stored) ? stored : null
  } catch {
    return null
  }
}

/** Remembers the wallet just connected. A refused write only loses the
 * reconnect after a reload. */
export function rememberConnectedWallet(
  storage: WalletStorage | null,
  walletId: string
): void {
  try {
    storage?.setItem(CONNECTED_WALLET_KEY, walletId)
  } catch {
    // Best effort, see above.
  }
}

/** Forgets the remembered wallet: on Disconnect, and when a restore fails. */
export function forgetConnectedWallet(storage: WalletStorage | null): void {
  try {
    storage?.removeItem(CONNECTED_WALLET_KEY)
  } catch {
    // Best effort: a value left behind is read again, and fails again.
  }
}
