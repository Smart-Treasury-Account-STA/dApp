import { STELLAR_CONFIG } from '@/config'
import { toError } from '@/lib/errorMessage'
import {
  classifyWalletNetwork,
  walletNetworkMismatchMessage,
} from '@/lib/walletNetwork'
import type { WalletNetworkStatus } from '@/lib/walletNetwork'
import type { WalletState } from '@/types'

type WalletOption = {
  id: string
  name?: string
}

type WalletAddressResult =
  | string
  | {
      address?: string
      publicKey?: string
    }

type WalletKit = {
  openModal?: (input: {
    onWalletSelected: (option: WalletOption) => Promise<void> | void
  }) => void
  setWallet?: (walletId: string) => void
  /** `skipRequestAccess` suppresses the kit's `requestAccess()` call, and with
   * it Freighter's approval popup -- required for any read that is not a
   * deliberate user action (see getConnectedAddress). */
  getAddress: (params?: {
    skipRequestAccess?: boolean
  }) => Promise<WalletAddressResult>
  /** The network the selected wallet is on. In kit 1.9.5, xBull, Albedo,
   * Lobstr, Rabet and Hana throw here; Freighter and Klever forward the
   * request to their extension. */
  getNetwork?: () => Promise<{ network: string; networkPassphrase: string }>
  signAuthEntry?: (
    preimageXdr: string,
    options: { address: string; networkPassphrase: string }
  ) => Promise<string | { signedAuthEntry?: string; signerAddress?: string }>
  /** SEP-43. Optional because a wallet may not implement it -- Freighter
   * does, several others do not, and there is no fallback (see signMessage
   * below). */
  signMessage?: (
    message: string,
    options: { address: string; networkPassphrase: string }
  ) => Promise<string | { signedMessage?: string; signerAddress?: string }>
  signTransaction?: (
    transactionXdr: string,
    options: { address: string; networkPassphrase: string }
  ) => Promise<
    | string
    | {
        signedTxXdr?: string
        signedTransaction?: string
        signerAddress?: string
      }
  >
}

type WalletModuleClass = new () => unknown

type WalletKitModule = {
  StellarWalletsKit: new (input: {
    network: string
    selectedWalletId: string
    modules: unknown[]
  }) => WalletKit
  FREIGHTER_ID?: string
  WalletType?: { freighter?: string }
  FreighterModule: WalletModuleClass
  xBullModule: WalletModuleClass
  AlbedoModule: WalletModuleClass
  LobstrModule: WalletModuleClass
  RabetModule: WalletModuleClass
  HanaModule: WalletModuleClass
  KleverModule: WalletModuleClass
}

/**
 * The wallets offered in the chooser: the kit's Stellar wallet modules that
 * need no constructor options. Listed here rather than taken from
 * `allowAllModules()`, so what the app offers is decided in this file.
 *
 * HOT Wallet is left out on purpose, and patched out of the kit's entry point
 * (`patches/`, `pnpm-workspace.yaml`): its module drags the NEAR and Solana
 * SDKs into the wallet chunk and, with them, most of the advisories `pnpm
 * audit` used to report. Trezor, Ledger and WalletConnect were never offered
 * (the kit's entry point does not load them) and are not installed.
 */
function walletModules(kitModule: WalletKitModule): unknown[] {
  return [
    new kitModule.FreighterModule(),
    new kitModule.xBullModule(),
    new kitModule.AlbedoModule(),
    new kitModule.LobstrModule(),
    new kitModule.RabetModule(),
    new kitModule.HanaModule(),
    new kitModule.KleverModule(),
  ]
}

type WalletKitHandle = {
  kit: WalletKit
  selectedWalletId?: string
}

let kitHandle: WalletKitHandle | null = null

/**
 * Runs a wallet kit call and rethrows what it rejects with as an `Error`.
 * Kit modules reject with plain `{ code, message, ext }` objects
 * (`parseError` in kit 1.9.5), which every `instanceof Error` check and
 * `String()` downstream turned into "[object Object]".
 */
async function fromWallet<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call()
  } catch (error) {
    throw toError(error)
  }
}

type ModalCapableKit = Pick<WalletKit, 'openModal' | 'setWallet'>

/**
 * Opens the Wallets Kit selection modal and resolves with the wallet the user
 * picked, or `undefined` when the kit exposes no modal.
 */
export async function selectWalletThroughModal(
  kit: ModalCapableKit
): Promise<string | undefined> {
  const { openModal } = kit
  if (typeof openModal !== 'function') {
    return undefined
  }

  return new Promise<string>((resolve) => {
    // Invoked with `kit` as the receiver. The kit reads `this` (for
    // `this.modalElement`), and ES modules are strict mode, so calling the
    // detached reference would leave `this` undefined and throw before the
    // modal ever renders.
    openModal.call(kit, {
      onWalletSelected: async (option: { id: string; name?: string }) => {
        if (typeof kit.setWallet === 'function') {
          kit.setWallet(option.id)
        }
        resolve(option.id)
      },
    })
  })
}

/** The address a kit's `getAddress` answered with, in either of its shapes. */
function addressFrom(result: WalletAddressResult): string | null {
  return typeof result === 'string'
    ? result
    : (result.address ?? result.publicKey ?? null)
}

/**
 * A kit for the configured network with `selectedWalletId` selected.
 *
 * The kit is constructed for the configured network, the same passphrase
 * `signTransaction` and `signAuthEntry` pass on every call. The kit's own
 * `WalletNetwork` enum values are the passphrases themselves, so the
 * configured value goes straight through. This used to be pinned to
 * `WalletNetwork.TESTNET`, which left the kit advertising testnet to wallet
 * modules while the app built and signed mainnet transactions.
 */
async function createKit(
  selectedWalletId?: string
): Promise<{ kit: WalletKit; selectedWalletId: string }> {
  const kitModule =
    (await import('@creit.tech/stellar-wallets-kit')) as unknown as WalletKitModule
  const walletId =
    selectedWalletId ??
    kitModule.FREIGHTER_ID ??
    kitModule.WalletType?.freighter ??
    'freighter'
  const kit = new kitModule.StellarWalletsKit({
    network: STELLAR_CONFIG.networkPassphrase,
    selectedWalletId: walletId,
    modules: walletModules(kitModule),
  })
  return { kit, selectedWalletId: walletId }
}

/** Opens the wallet selection modal and returns the connected wallet. */
export async function connectWallet(): Promise<WalletState> {
  const { kit, selectedWalletId } = await createKit()

  kitHandle = { kit, selectedWalletId }

  const pickedWalletId = await selectWalletThroughModal(kit)
  if (pickedWalletId) {
    kitHandle = { kit, selectedWalletId: pickedWalletId }
  }

  const address = addressFrom(await fromWallet(() => kit.getAddress()))

  return {
    address,
    walletName: kitHandle.selectedWalletId ?? 'Stellar wallet',
    connected: Boolean(address),
  }
}

/** How long a silent restore may take before the page stops waiting for it.
 * Above freighter-api's own 2 s timeouts on its connection check and its
 * address read, so those answer first when the extension is missing. */
const RESTORE_TIMEOUT_MS = 4_000

/**
 * Reconnects `walletId` after a reload without any window: the address is
 * read with `skipRequestAccess`, the same silent read `getConnectedAddress`
 * polls with. Only call it for a wallet `readRestorableWallet` accepts;
 * other wallets ignore the flag and may open a window.
 *
 * Resolves with the wallet, or null when the extension is missing, locked,
 * no longer allows this site, or does not answer in time. Never throws.
 *
 * The kit becomes the connected one only if none is connected by then: a
 * connect the person made meanwhile must keep its own kit, or signatures
 * would go to the wrong wallet module.
 */
export async function restoreWallet(
  walletId: string
): Promise<WalletState | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timedOut = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), RESTORE_TIMEOUT_MS)
  })
  try {
    const restore = async () => {
      const { kit } = await createKit(walletId)
      const address = addressFrom(
        await kit.getAddress({ skipRequestAccess: true })
      )
      return address ? { kit, address } : null
    }
    const restored = await Promise.race([restore(), timedOut])
    if (!restored) return null
    if (!kitHandle) {
      kitHandle = { kit: restored.kit, selectedWalletId: walletId }
    }
    return { address: restored.address, walletName: walletId, connected: true }
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Drops the connected kit so the next connect starts from the wallet chooser
 * again. Used when the operator needs to switch accounts — a treasury write is
 * only valid from the registered signer, so switching is a routine action here.
 */
export function disconnectWallet() {
  kitHandle = null
}

/**
 * Re-reads the currently connected kit's address, or `null` if nothing is
 * connected. Neither Freighter nor this kit emits an event when the
 * extension's selected account changes — switching accounts in Freighter
 * itself leaves this dApp's cached `wallet.address` stale until something
 * calls `getAddress()` again. `WalletProvider` polls this to catch that
 * without requiring a manual disconnect/reconnect. Swallows errors (a
 * locked or disconnected extension) rather than throwing, since a poll
 * failing once is not the caller's problem.
 *
 * `skipRequestAccess: true` is what makes polling safe, and is not optional
 * here. The kit's FreighterModule.getAddress calls `requestAccess()` first
 * unless told not to (verified in
 * `@creit.tech/stellar-wallets-kit@1.9.5/modules/freighter.module.mjs`), and
 * `requestAccess()` opens the extension's approval popup whenever the
 * currently selected account has not yet granted this origin -- which is
 * exactly the situation right after someone switches accounts in Freighter,
 * the one case this poll exists to detect. Without this flag the poll opened
 * a new popup every tick, stacking windows faster than they could be
 * dismissed. Read-only address reads must never prompt.
 */
export async function getConnectedAddress(): Promise<string | null> {
  if (!kitHandle?.kit) return null
  try {
    return addressFrom(
      await kitHandle.kit.getAddress({ skipRequestAccess: true })
    )
  } catch {
    return null
  }
}

/** How long `readWalletNetwork` waits for an answer. Freighter's request to
 * its extension has no timeout of its own, and signing waits on this. */
const WALLET_NETWORK_TIMEOUT_MS = 1_500

/**
 * The connected wallet's network against the configured one. `unknown` when
 * nothing is connected, the wallet has no `getNetwork`, it throws (five of
 * the seven kit modules do, xBull with a plain object), it does not answer
 * within `WALLET_NETWORK_TIMEOUT_MS`, or it answers without a passphrase.
 */
export async function readWalletNetwork(): Promise<WalletNetworkStatus> {
  const kit = kitHandle?.kit
  if (!kit || typeof kit.getNetwork !== 'function') return { kind: 'unknown' }
  let timer: ReturnType<typeof setTimeout> | undefined
  const timedOut = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), WALLET_NETWORK_TIMEOUT_MS)
  })
  let reported: unknown
  try {
    reported = await Promise.race([kit.getNetwork(), timedOut])
  } catch {
    return { kind: 'unknown' }
  } finally {
    clearTimeout(timer)
  }
  return classifyWalletNetwork(reported, STELLAR_CONFIG.networkPassphrase)
}

/**
 * Refuses to sign when the wallet *reports* a network other than the one
 * this deployment signs for: the spec's guard against mainnet actions taken
 * on a testnet wallet (tranche-3 spec, §3.1.1 and §6). A wallet that cannot
 * report its network proceeds: its signature is still bound to the
 * configured passphrase, so a mismatch fails on the network rather than
 * signing for the wrong one.
 *
 * Called before every signature: `signTransaction`, `signAuthEntry` and
 * `signMessage`.
 */
export async function assertWalletNetwork(): Promise<void> {
  const status = await readWalletNetwork()
  if (status.kind === 'mismatch') {
    throw new Error(
      walletNetworkMismatchMessage(
        status.walletPassphrase,
        STELLAR_CONFIG.networkPassphrase
      )
    )
  }
}

export async function signAuthEntry(preimageXdr: string, address: string) {
  if (!kitHandle?.kit) {
    throw new Error('No wallet is connected.')
  }
  const { kit } = kitHandle
  if (typeof kit.signAuthEntry !== 'function') {
    throw new Error('Connected wallet does not expose signAuthEntry.')
  }
  const sign = kit.signAuthEntry.bind(kit)
  await assertWalletNetwork()

  const result = await fromWallet(() =>
    sign(preimageXdr, {
      address,
      networkPassphrase: STELLAR_CONFIG.networkPassphrase,
    })
  )
  if (typeof result === 'string') {
    return { signature: result }
  }
  if (!result.signedAuthEntry) {
    return undefined
  }
  return {
    signature: result.signedAuthEntry,
    signerAddress: result.signerAddress,
  }
}

/**
 * Signs an arbitrary string with the connected wallet (SEP-43 `signMessage`),
 * used to prove control of an address without submitting anything on-chain.
 *
 * Not every wallet implements it, and there is no fallback: the operator
 * token is a single shared secret that must not be handed to users, so a
 * wallet that cannot sign a message cannot authenticate here. The error says
 * so in the words the person needs, because it is shown to them.
 */
export async function signMessage(message: string, address: string) {
  if (!kitHandle?.kit) {
    throw new Error('No wallet is connected.')
  }
  const { kit } = kitHandle
  if (typeof kit.signMessage !== 'function') {
    throw new Error(
      'This wallet cannot sign messages. Connect a wallet that supports message signing to continue.'
    )
  }
  const sign = kit.signMessage.bind(kit)
  await assertWalletNetwork()

  const result = await fromWallet(() =>
    sign(message, {
      address,
      networkPassphrase: STELLAR_CONFIG.networkPassphrase,
    })
  )
  const signedMessage =
    typeof result === 'string' ? result : result?.signedMessage
  if (!signedMessage) {
    throw new Error(
      'This wallet cannot sign messages. Connect a wallet that supports message signing to continue.'
    )
  }
  // Same check as signDelegatedAuthEntry: Freighter signs with whichever
  // account is active in the extension, not necessarily the one asked for.
  // The server would reject that signature with nothing more specific than
  // "not accepted", so name the mismatch here, where it can be acted on.
  const signerAddress =
    typeof result === 'string' ? address : (result?.signerAddress ?? address)
  if (signerAddress !== address) {
    throw new Error(
      `Wallet signed with ${signerAddress} instead of the connected account ${address}. Switch to that account in your wallet and try again.`
    )
  }
  return signedMessage
}

export async function signTransaction(transactionXdr: string, address: string) {
  if (!kitHandle?.kit) {
    throw new Error('No wallet is connected.')
  }
  const { kit } = kitHandle
  if (typeof kit.signTransaction !== 'function') {
    throw new Error('Connected wallet does not expose signTransaction.')
  }
  const sign = kit.signTransaction.bind(kit)
  await assertWalletNetwork()

  const result = await fromWallet(() =>
    sign(transactionXdr, {
      address,
      networkPassphrase: STELLAR_CONFIG.networkPassphrase,
    })
  )
  if (typeof result === 'string') {
    return { xdr: result }
  }
  const xdr = result.signedTxXdr ?? result.signedTransaction
  if (!xdr) return undefined
  // signerAddress is the account the wallet actually signed with -- see
  // signEnvelope in stellarClient.ts for why the caller must check this
  // instead of trusting the requested `address` was honored.
  return { xdr, signerAddress: result.signerAddress }
}
