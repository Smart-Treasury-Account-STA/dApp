import {
  BASE_FEE,
  Transaction,
  TransactionBuilder,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk'
import {
  addressScVal,
  buildClassicAuthEntry,
  bytesN32ScVal,
  inclusionFee,
  selectAllInvocationsForAddress,
  signerDelegatedScVal,
  u32ScVal,
} from 'sta-sdk'

import { STELLAR_CONFIG } from '@/config'
import { assertFactoryUnchanged } from '@/lib/factoryCheck'
import {
  SubmissionRejectedError,
  getServer,
  invokeContractOperation,
  signEnvelope,
  submitSignedTransaction,
  walletSigningCallback,
} from '@/lib/stellarClient'
import type { TransactionReceipt, WalletSigning } from '@/types'

export type DeployedAccountResult = {
  smartAccountId: string
  policyEngineId: string
  intentRegistryId: string
  recoveryManagerId: string
  transferAdapterId: string
  splitAdapterId: string
}

export type DeployAccountResult = {
  receipt: TransactionReceipt
  deployed: DeployedAccountResult
}

/** The guardian threshold the factory accepts: 1 to 20 (the guardian cap). */
const MIN_GUARDIAN_THRESHOLD = 1
const MAX_GUARDIAN_THRESHOLD = 20

/**
 * A transaction was (or may have been) submitted and its outcome is not
 * known: it may still land. Nothing may be assumed deployed or undeployed,
 * and the caller must not deploy again; re-check by `txHash` instead.
 */
export class DeployOutcomeUnknownError extends Error {
  constructor(
    readonly txHash: string,
    options?: { cause?: unknown }
  ) {
    super(
      `The deployment outcome is not known yet: the transaction may still be included. Transaction hash: ${txHash}. Check the hash before deploying again.`,
      options
    )
    this.name = 'DeployOutcomeUnknownError'
  }
}

export type DeployOptions = {
  guardianThreshold: number
  /** Called with the signed transaction's hash right before it is sent. */
  onSubmitting?: (submission: { txHash: string; submittedAt: number }) => void
}

export type DeployResultReading =
  | { kind: 'success'; deployed: DeployedAccountResult }
  | { kind: 'failed' }
  | { kind: 'unknown' }
  | { kind: 'expired' }
  /** Not found, and the RPC's history does not reach back far enough to
   * tell whether it landed. */
  | { kind: 'unverifiable' }

// The transaction is built with setTimeout(120): past that it cannot be
// included. 180 s leaves room for clock skew and ledger close.
const INCLUSION_WINDOW_MS = 180_000
// How far before submission the RPC history must start to prove absence.
const HISTORY_MARGIN_MS = 60_000

function randomSaltHex(): string {
  const bytes = new Uint8Array(32)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(
    ''
  )
}

/**
 * account_factory.deploy_account is only usable once these two env vars are
 * configured: the factory's own contract id, and the shared relayer's
 * public address (passed as `executor` so the relayer can service the new
 * treasury's scheduled payments immediately). Both are optional at the env
 * layer (src/lib/env.ts) precisely so an environment that hasn't set up the
 * deploy feature yet doesn't fail config validation for the whole app --
 * this is where that absence actually gets surfaced, to whoever tries to
 * use the feature rather than to every page load.
 */
export function requireFactoryConfig() {
  const { accountFactoryId, relayerExecutorAddress } = STELLAR_CONFIG
  if (!accountFactoryId) {
    throw new Error(
      'Treasury deployment is not configured: NEXT_PUBLIC_ACCOUNT_FACTORY_ID is not set.'
    )
  }
  if (!relayerExecutorAddress) {
    throw new Error(
      'Treasury deployment is not configured: NEXT_PUBLIC_RELAYER_EXECUTOR_ADDRESS is not set.'
    )
  }
  return { accountFactoryId, relayerExecutorAddress }
}

function decodeDeployedAccount(value: unknown): DeployedAccountResult {
  const record = (value ?? {}) as Record<string, unknown>
  const smartAccountId = record.smart_account
  const policyEngineId = record.policy_engine
  const intentRegistryId = record.intent_registry
  const recoveryManagerId = record.recovery_manager
  const transferAdapterId = record.transfer_adapter
  const splitAdapterId = record.split_adapter

  if (
    typeof smartAccountId !== 'string' ||
    typeof policyEngineId !== 'string' ||
    typeof intentRegistryId !== 'string' ||
    typeof recoveryManagerId !== 'string' ||
    typeof transferAdapterId !== 'string' ||
    typeof splitAdapterId !== 'string'
  ) {
    throw new Error(
      'account_factory.deploy_account did not return a complete DeployedAccount — the transaction succeeded but its return value could not be decoded.'
    )
  }

  return {
    smartAccountId,
    policyEngineId,
    intentRegistryId,
    recoveryManagerId,
    transferAdapterId,
    splitAdapterId,
  }
}

/**
 * Deploys a brand-new Smart Treasury Account (smart_account + 5 supporting
 * contracts) via account_factory.deploy_account — Tier 1 "guided" setup
 * (smart-contracts repo's docs/DAPP_INTEGRATION_SPEC.md §12.2/§12.3): the
 * connected wallet becomes owner + policy admin + recovery admin together,
 * with itself as the sole Signer::Delegated, the caller's
 * `guardianThreshold` (1 to 20; no guardians are registered by this call), and the
 * shared relayer's known address as executor so it can service this
 * treasury's scheduled payments immediately.
 *
 * The auth wrinkle this has to handle: `caller.require_auth()` fires at six
 * separate, sibling (non-nested) points in deploy_account's call tree — its
 * own body, plus once inside each of the five sub-contracts' own
 * `initialize` — not just at the root. A plain envelope (source-account)
 * signature only covers root-level require_auth(), so this discovers every
 * node via simulate-in-recording-mode and signs each one as its own
 * standard (non-custom-account) Address credential entry — the SDK's
 * `buildClassicAuthEntry`, the same primitive its Entry B uses, repeated per
 * node instead of once. This is unrelated to smart_account's custom
 * AuthPayload machinery: it doesn't exist yet at deploy time, and `caller`
 * here is an ordinary wallet key the whole way through.
 *
 * Before any of that, the factory is checked against the published pins
 * (`assertFactoryUnchanged`, review F4): its admin can repoint the code it
 * deploys. The deployed instances are checked again at registration.
 */
export async function deployAccount(
  wallet: WalletSigning,
  options: DeployOptions
): Promise<DeployAccountResult> {
  const { guardianThreshold, onSubmitting } = options
  if (
    !Number.isInteger(guardianThreshold) ||
    guardianThreshold < MIN_GUARDIAN_THRESHOLD ||
    guardianThreshold > MAX_GUARDIAN_THRESHOLD
  ) {
    throw new Error(
      `The guardian threshold must be a whole number from ${MIN_GUARDIAN_THRESHOLD} to ${MAX_GUARDIAN_THRESHOLD}.`
    )
  }
  const { accountFactoryId, relayerExecutorAddress } = requireFactoryConfig()
  await assertFactoryUnchanged(accountFactoryId, wallet.address)
  const server = getServer()
  const latestLedger = await server.getLatestLedger()
  const signatureExpirationLedger = latestLedger.sequence + 100

  const args = [
    addressScVal(wallet.address),
    bytesN32ScVal(randomSaltHex()),
    xdr.ScVal.scvVec([signerDelegatedScVal(wallet.address)]),
    xdr.ScVal.scvMap([]),
    u32ScVal(guardianThreshold),
    addressScVal(relayerExecutorAddress),
  ]

  // A fresh, throwaway Account fetch for the discovery simulation --
  // TransactionBuilder.build() mutates whatever Account object it's given
  // (incrementSequenceNumber(), as a side effect of every build() call, per
  // the SDK's own transaction_builder.js). Reusing one Account object across
  // both this discovery build and the final tx build below would leave the
  // final tx's sequence number one higher than the network actually expects
  // (this discovery tx is only ever simulated, never submitted), failing
  // every submission with tx_bad_seq.
  const discoverySource = await server.getAccount(wallet.address)
  const discoveryTx = new TransactionBuilder(discoverySource, {
    fee: BASE_FEE,
    networkPassphrase: STELLAR_CONFIG.networkPassphrase,
  })
    .addOperation(
      invokeContractOperation(accountFactoryId, 'deploy_account', args, [])
    )
    .setTimeout(60)
    .build()

  const simulation = await server.simulateTransaction(discoveryTx)
  if ('error' in simulation) {
    throw new Error(simulation.error)
  }

  const rawAuth = simulation.result?.auth ?? []
  const invocations = selectAllInvocationsForAddress(rawAuth, wallet.address)
  if (invocations.length === 0 && rawAuth.length === 0) {
    throw new Error(
      "Simulation recorded no authorization requirement for the connected wallet — account_factory.deploy_account's authorization shape may have changed."
    )
  }

  // When the connected wallet is both the transaction's source account and
  // `caller` (always true for this call), Soroban's recording-mode
  // simulation satisfies every caller.require_auth() node via
  // source-account credentials rather than explicit Address-credential
  // entries -- selectAllInvocationsForAddress correctly returns none of
  // those, and `invocations` being empty here is expected, not an error:
  // the envelope signature below already covers it. Verified directly
  // against a live testnet simulation of this exact call (2026-09-07) --
  // the recorded auth entry's credentials discriminant is
  // SOROBAN_CREDENTIALS_SOURCE_ACCOUNT (0), not _ADDRESS (1).
  const sign = walletSigningCallback(wallet)
  const signedEntries: xdr.SorobanAuthorizationEntry[] = []
  for (const invocation of invocations) {
    signedEntries.push(
      await buildClassicAuthEntry(
        wallet.address,
        invocation,
        sign,
        signatureExpirationLedger,
        STELLAR_CONFIG.networkPassphrase
      )
    )
  }

  // Fetched fresh (not reused from discoverySource above, for the mutation
  // reason noted there) -- also naturally reflects the account's current
  // sequence number after however long the signing round trip above took.
  const source = await server.getAccount(wallet.address)
  const tx = new TransactionBuilder(source, {
    fee: await inclusionFee(server),
    networkPassphrase: STELLAR_CONFIG.networkPassphrase,
  })
    .addOperation(
      invokeContractOperation(
        accountFactoryId,
        'deploy_account',
        args,
        signedEntries
      )
    )
    .setTimeout(120)
    .build()

  const prepared = await server.prepareTransaction(tx)
  const signedTxXdr = await signEnvelope(wallet, prepared.toXDR())

  const signedTx = new Transaction(
    signedTxXdr,
    STELLAR_CONFIG.networkPassphrase
  )
  // The hash is fixed by the signed envelope, so it is known (and handed to
  // the caller to persist) before anything is sent: whatever happens next,
  // the transaction can be looked up by it.
  const txHash = signedTx.hash().toString('hex')
  onSubmitting?.({ txHash, submittedAt: Date.now() })

  let receipt: TransactionReceipt
  try {
    receipt = await submitSignedTransaction(signedTx)
  } catch (error) {
    // Only a definitive rejection means nothing was deployed. Any other
    // failure (network drop while sending or polling, DUPLICATE) leaves the
    // transaction free to land.
    if (error instanceof SubmissionRejectedError) throw error
    throw new DeployOutcomeUnknownError(txHash)
  }

  if (receipt.status === 'FAILED') {
    throw new Error(
      `account_factory.deploy_account did not succeed (status: ${receipt.status}). No treasury was deployed.`
    )
  }
  if (receipt.status !== 'SUCCESS') {
    throw new DeployOutcomeUnknownError(txHash)
  }

  // submitSignedTransaction already polled to a terminal status but only
  // returns {hash, status, latestLedger} -- fetch once more to read back
  // the DeployedAccount struct the call actually returned.
  // The treasury exists on-chain by now, so any failure reading it back must
  // not read as "nothing deployed": the caller re-checks by hash.
  let deployed: DeployedAccountResult
  try {
    const txResult = await server.getTransaction(receipt.hash)
    if (!('returnValue' in txResult) || !txResult.returnValue) {
      throw new Error(
        'deploy_account succeeded but its return value could not be read back — cannot recover the deployed contract addresses.'
      )
    }
    deployed = decodeDeployedAccount(scValToNative(txResult.returnValue))
  } catch (error) {
    throw new DeployOutcomeUnknownError(txHash, { cause: error })
  }
  return { receipt, deployed }
}

/**
 * Looks a previously submitted deployment up by hash, for a caller that lost
 * the live submission (reload, timeout). NOT_FOUND is `unknown` while the
 * transaction could still be included and `expired` once its 120 s window
 * has certainly closed, at which point it can never land.
 */
export async function readDeployResult(
  txHash: string,
  submittedAt: number,
  now = Date.now()
): Promise<DeployResultReading> {
  const txResult = await getServer().getTransaction(txHash)

  if (txResult.status === 'FAILED') return { kind: 'failed' }
  if (txResult.status === 'NOT_FOUND') {
    if (now - submittedAt <= INCLUSION_WINDOW_MS) return { kind: 'unknown' }
    // A node that has not yet closed a ledger past the inclusion window
    // cannot say the transaction never landed: keep waiting.
    const latest = Number(txResult.latestLedgerCloseTime) * 1000
    if (
      !Number.isFinite(latest) ||
      latest < submittedAt + INCLUSION_WINDOW_MS
    ) {
      return { kind: 'unknown' }
    }
    // The RPC keeps a limited history. Absence proves "never landed" only
    // when that history started before the submission (with a minute of
    // slack); otherwise the transaction may have landed and been pruned.
    const oldest = Number(txResult.oldestLedgerCloseTime) * 1000
    return oldest > 0 &&
      Number.isFinite(oldest) &&
      oldest <= submittedAt - HISTORY_MARGIN_MS
      ? { kind: 'expired' }
      : { kind: 'unverifiable' }
  }
  if (!('returnValue' in txResult) || !txResult.returnValue) {
    throw new Error(
      'deploy_account succeeded but its return value could not be read back — cannot recover the deployed contract addresses.'
    )
  }
  return {
    kind: 'success',
    deployed: decodeDeployedAccount(scValToNative(txResult.returnValue)),
  }
}
