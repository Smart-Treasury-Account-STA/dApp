import { xdr } from '@stellar/stellar-sdk'
import { Buffer } from 'buffer'
import {
  addressScVal,
  boolScVal,
  bytesN32ScVal,
  contextTypeDefaultScVal,
  i128ScVal,
  signerDelegatedScVal,
  structScVal,
  symbolScVal,
  u32ScVal,
} from 'sta-sdk'

import { STELLAR_CONFIG } from '@/config'
import type { AssetUnit } from '@/lib/amount'
import { formatExactTokenAmount } from '@/lib/display'
import type { ContractSet } from '@/lib/env'
import { supportedTokens } from '@/lib/tokens'

export type WriteStrategy = 'custom-account' | 'source-account'

export type WriteOperation = {
  id: string
  contractId: string
  functionName: string
  args: xdr.ScVal[]
  strategy: WriteStrategy
  /** What the confirm step says the write does, in the mockups' plain
   * words: token symbols and amounts, never base units, context rule ids or
   * policy versions. */
  summary: string
}

const STRKEY = /^[GC][A-Z2-7]{55}$/

/**
 * A token as a summary names it: the symbol of a supported token, matched
 * by contract id first; otherwise the symbol its unit carries, unless that
 * is itself an address (the create runner falls back to the contract id);
 * otherwise null.
 */
function tokenSymbol(asset: string, unit?: AssetUnit): string | null {
  const supported = supportedTokens().find(
    (token) => token.contractId === asset
  )
  if (supported) return supported.symbol
  const symbol = unit?.symbol.trim()
  return symbol && !STRKEY.test(symbol) ? symbol : null
}

export function addSignerOperation({
  contextRuleId,
  signerAddress,
  contracts = STELLAR_CONFIG.contracts,
}: {
  contextRuleId: number
  signerAddress: string
  contracts?: ContractSet
}): WriteOperation {
  return {
    id: `add-signer:${contextRuleId}:${signerAddress}`,
    contractId: contracts.smartAccount,
    functionName: 'add_signer',
    args: [u32ScVal(contextRuleId), signerDelegatedScVal(signerAddress)],
    strategy: 'custom-account',
    summary: `Add ${signerAddress} as a signer.`,
  }
}

export function removeSignerOperation({
  contextRuleId,
  signerId,
  signerAddress,
  contracts = STELLAR_CONFIG.contracts,
}: {
  contextRuleId: number
  signerId: number
  /** Named in the summary; the call itself takes only the id. */
  signerAddress?: string
  contracts?: ContractSet
}): WriteOperation {
  return {
    id: `remove-signer:${contextRuleId}:${signerId}`,
    contractId: contracts.smartAccount,
    functionName: 'remove_signer',
    args: [u32ScVal(contextRuleId), u32ScVal(signerId)],
    strategy: 'custom-account',
    summary: signerAddress
      ? `Remove ${signerAddress} as a signer.`
      : 'Remove this signer.',
  }
}

export function addContextRuleOperation({
  name,
  signerAddress,
  contracts = STELLAR_CONFIG.contracts,
}: {
  name: string
  signerAddress: string
  contracts?: ContractSet
}): WriteOperation {
  return {
    id: `add-context-rule:${name}:${signerAddress}`,
    contractId: contracts.smartAccount,
    functionName: 'add_context_rule',
    args: [
      contextTypeDefaultScVal(),
      xdr.ScVal.scvString(name),
      xdr.ScVal.scvVoid(), // valid_until: Option<u32> = None
      xdr.ScVal.scvVec([signerDelegatedScVal(signerAddress)]),
      xdr.ScVal.scvMap([]), // policies: none at creation -- see this plan's Global Constraints
    ],
    strategy: 'custom-account',
    summary: `Create a new, independent context rule "${name}" with ${signerAddress} as its sole signer.`,
  }
}

export function removeContextRuleOperation({
  contextRuleId,
  contracts = STELLAR_CONFIG.contracts,
}: {
  contextRuleId: number
  contracts?: ContractSet
}): WriteOperation {
  return {
    id: `remove-context-rule:${contextRuleId}`,
    contractId: contracts.smartAccount,
    functionName: 'remove_context_rule',
    args: [u32ScVal(contextRuleId)],
    strategy: 'custom-account',
    summary: `Remove context rule ${contextRuleId} entirely.`,
  }
}

// Emergency controls. All three are gated by `ownable::enforce_owner_auth`,
// a plain `owner.require_auth()` on the owner's own G-address (smart-contracts
// `contracts/smart_account/src/lib.rs`: `freeze`, and `pause` / `unpause` in
// the `OzPausable` impl), so the owner's wallet signs them as the transaction
// source -- `source-account`, like the policy_engine writes -- not through the
// smart account's custom AuthPayload. While paused or frozen, the account
// refuses transfers, splits, and creating, cancelling or running scheduled
// payments (`ensure_active`). Simulated against the testnet reference
// treasury: each records one source-account entry for its own call, nothing
// nested, and `pause` from any other address fails with #8011.

/** `smart_account.pause(caller)`. `pause` checks `caller` is the owner too
 * (#8011 otherwise), and fails on an account that is already paused. */
export function pauseOperation({
  owner,
  contracts = STELLAR_CONFIG.contracts,
}: {
  owner: string
  contracts?: ContractSet
}): WriteOperation {
  return {
    id: `pause:${contracts.smartAccount}`,
    contractId: contracts.smartAccount,
    functionName: 'pause',
    args: [addressScVal(owner)],
    strategy: 'source-account',
    summary:
      'Pause this treasury. Payments, splits and scheduled payments are refused until the owner resumes it.',
  }
}

/** `smart_account.unpause(caller)`, the owner only. Fails with #1001 on an
 * account that is not paused (seen in simulation). Does not lift a freeze. */
export function unpauseOperation({
  owner,
  contracts = STELLAR_CONFIG.contracts,
}: {
  owner: string
  contracts?: ContractSet
}): WriteOperation {
  return {
    id: `unpause:${contracts.smartAccount}`,
    contractId: contracts.smartAccount,
    functionName: 'unpause',
    args: [addressScVal(owner)],
    strategy: 'source-account',
    summary:
      'Resume this treasury. Payments, splits and scheduled payments are accepted again.',
  }
}

/**
 * `smart_account.freeze()`, no arguments; the contract reads its owner
 * itself. One-way: there is no `unfreeze`, and only `apply_recovery` (a
 * guardian recovery) clears the flag.
 */
export function freezeOperation({
  contracts = STELLAR_CONFIG.contracts,
}: {
  contracts?: ContractSet
}): WriteOperation {
  return {
    id: `freeze:${contracts.smartAccount}`,
    contractId: contracts.smartAccount,
    functionName: 'freeze',
    args: [],
    strategy: 'source-account',
    summary:
      'Freeze this treasury. Payments, splits and scheduled payments are refused. This is irreversible: there is no unfreeze, and only a guardian recovery can lift the freeze.',
  }
}

/**
 * `policy_engine.set_asset_rule`.
 *
 * Enabling takes the cap in base units, as the contract does, and requires
 * the asset's `unit` so the confirmation states the cap in that unit: a cap
 * is never confirmed on an unknown scale. The amount is grouped but never
 * cut (`formatExactTokenAmount`), so what is confirmed is what is signed.
 * Disabling writes a zero cap (the contract accepts any cap on a disabled
 * rule) and needs no unit, so an asset whose `decimals()` cannot be read can
 * still be switched off. A token without a known symbol is named by its
 * short address.
 */
export function setAssetRuleOperation(
  input: (
    | { enabled: true; maxSingleTransfer: string; unit: AssetUnit }
    | { enabled: false }
  ) & { asset: string; contracts?: ContractSet }
): WriteOperation {
  const { asset, contracts = STELLAR_CONFIG.contracts } = input
  const cap = input.enabled ? BigInt(input.maxSingleTransfer) : 0n
  return {
    id: `set-asset-rule:${asset}`,
    contractId: contracts.policyEngine,
    functionName: 'set_asset_rule',
    args: [
      addressScVal(asset),
      structScVal({
        enabled: boolScVal(input.enabled),
        max_single_transfer: i128ScVal(cap),
      }),
    ],
    strategy: 'source-account',
    summary: assetRuleSummary(input, cap),
  }
}

function assetRuleSummary(
  input: { asset: string } & (
    { enabled: true; unit: AssetUnit } | { enabled: false }
  ),
  cap: bigint
): string {
  const symbol = tokenSymbol(
    input.asset,
    input.enabled ? input.unit : undefined
  )
  // The full contract id, never a short form: which token's limit changes
  // is what this confirmation lets the operator check.
  const token = symbol ?? `token ${input.asset}`
  if (!input.enabled) return `Turn off payments in ${token}.`
  const amount = formatExactTokenAmount(cap, input.unit.decimals)
  return symbol
    ? `Set the ${symbol} limit to ${amount} ${symbol} per payment.`
    : `Set the limit of ${token} to ${amount} per payment.`
}

/**
 * Adds or removes one address from `policy_engine`'s allowlist.
 *
 * Keeps the contract's word — the entrypoint is `set_recipient_allowed` and
 * its refusal is `RecipientNotAllowed` (#2004). Everywhere the operator can
 * see, the same address is a *destination*; the contract's spelling stops at
 * this call boundary.
 */
export function setRecipientAllowedOperation({
  allowed,
  recipient,
  label,
  contracts = STELLAR_CONFIG.contracts,
}: {
  allowed: boolean
  recipient: string
  /** The recipient's contact name, shown before its full address. */
  label?: string
  contracts?: ContractSet
}): WriteOperation {
  // The full address, never a short form: a look-alike address sharing the
  // first and last characters is what this confirmation must let the
  // operator catch.
  const who = label ? `${label} (${recipient})` : recipient
  return {
    id: `set-recipient:${recipient}`,
    contractId: contracts.policyEngine,
    functionName: 'set_recipient_allowed',
    args: [addressScVal(recipient), boolScVal(allowed)],
    strategy: 'source-account',
    summary: allowed ? `Allow payments to ${who}.` : `Stop payments to ${who}.`,
  }
}

/**
 * The payments each policy operation covers, as the Payments page names
 * them. The smart account checks `transfer` for a payment to one
 * beneficiary and for every scheduled or recurring payment it runs, and
 * `split` for a payment shared between several (smart-contracts
 * `contracts/smart_account/src/lib.rs`, `OP_TRANSFER` and `OP_SPLIT`).
 */
const OPERATION_PAYMENTS: Readonly<Record<string, string>> = {
  transfer: 'single, scheduled and recurring payments',
  split: 'payments to several beneficiaries',
}

export function setOperationAllowedOperation({
  allowed,
  operation,
  contracts = STELLAR_CONFIG.contracts,
}: {
  allowed: boolean
  operation: string
  contracts?: ContractSet
}): WriteOperation {
  return {
    id: `set-operation:${operation}`,
    contractId: contracts.policyEngine,
    functionName: 'set_operation_allowed',
    args: [symbolScVal(operation), boolScVal(allowed)],
    strategy: 'source-account',
    summary: `Turn ${allowed ? 'on' : 'off'} ${
      OPERATION_PAYMENTS[operation] ?? `the ${operation} operation`
    }.`,
  }
}

export function bumpVersionOperation({
  nextVersion,
  contracts = STELLAR_CONFIG.contracts,
}: {
  nextVersion: number
  contracts?: ContractSet
}): WriteOperation {
  return {
    id: `bump-version:${nextVersion}`,
    contractId: contracts.policyEngine,
    functionName: 'bump_version',
    args: [u32ScVal(nextVersion)],
    strategy: 'source-account',
    summary: `Raise the policy version to ${nextVersion}. Every payment or scheduled intent still pinned to an older version will be rejected with #2006.`,
  }
}

/**
 * `recovery_manager.add_guardian` -- admin-gated (plain `Address::require_auth()`,
 * the same `source-account` strategy as the policy_engine writes above, not
 * smart_account's custom AuthPayload), so only the treasury's Recovery Admin
 * (the same key as Policy Admin/Owner under Tier 1 deploy -- see
 * DAPP_INTEGRATION_SPEC.md §12.1) can add one. A newly registered guardian
 * has a ~1 day activation delay before it counts toward guardian_threshold
 * (contracts/recovery_manager/src/lib.rs's GUARDIAN_ACTIVATION_DELAY_LEDGERS) --
 * this call only registers it, it does not make it live immediately.
 */
export function addGuardianOperation({
  guardian,
  contracts = STELLAR_CONFIG.contracts,
}: {
  guardian: string
  contracts?: ContractSet
}): WriteOperation {
  return {
    id: `add-guardian:${guardian}`,
    contractId: contracts.recoveryManager,
    functionName: 'add_guardian',
    args: [addressScVal(guardian)],
    strategy: 'source-account',
    summary: `Register ${guardian} as a guardian. It activates in about a day, not immediately.`,
  }
}

/**
 * The guardian writes below follow `add_guardian`: the recovery manager
 * checks its own admin (the treasury's creator, fixed at deployment) on the
 * three that propose or cancel, and nobody on the two `apply_*` calls, which
 * anyone may send once the ~1 day delay
 * (`GUARDIAN_CHANGE_DELAY_LEDGERS`) has passed. All are `source-account`
 * writes: the wallet signs the transaction, not a SmartAccount entry.
 *
 * A removal or a threshold change is two transactions a day apart: the
 * proposal changes nothing by itself, and nothing applies it automatically.
 */
export function proposeRemoveGuardianOperation({
  guardian,
  contracts = STELLAR_CONFIG.contracts,
}: {
  guardian: string
  contracts?: ContractSet
}): WriteOperation {
  return {
    id: `propose-remove-guardian:${guardian}`,
    contractId: contracts.recoveryManager,
    functionName: 'propose_remove_guardian',
    args: [addressScVal(guardian)],
    strategy: 'source-account',
    summary: `Schedule the removal of guardian ${guardian}. It stays a guardian until the removal is finished, which is possible after about a day and can be cancelled until then.`,
  }
}

export function cancelGuardianRemovalOperation({
  guardian,
  contracts = STELLAR_CONFIG.contracts,
}: {
  guardian: string
  contracts?: ContractSet
}): WriteOperation {
  return {
    id: `cancel-guardian-removal:${guardian}`,
    contractId: contracts.recoveryManager,
    functionName: 'cancel_guardian_removal',
    args: [addressScVal(guardian)],
    strategy: 'source-account',
    summary: `Cancel the scheduled removal of guardian ${guardian}. It stays a guardian.`,
  }
}

export function applyGuardianRemovalOperation({
  guardian,
  contracts = STELLAR_CONFIG.contracts,
}: {
  guardian: string
  contracts?: ContractSet
}): WriteOperation {
  return {
    id: `apply-guardian-removal:${guardian}`,
    contractId: contracts.recoveryManager,
    functionName: 'apply_guardian_removal',
    args: [addressScVal(guardian)],
    strategy: 'source-account',
    summary: `Finish removing guardian ${guardian}. It can no longer approve a recovery or freeze this treasury.`,
  }
}

export function proposeThresholdChangeOperation({
  newThreshold,
  contracts = STELLAR_CONFIG.contracts,
}: {
  newThreshold: number
  contracts?: ContractSet
}): WriteOperation {
  return {
    id: `propose-threshold-change:${newThreshold}`,
    contractId: contracts.recoveryManager,
    functionName: 'propose_threshold_change',
    args: [u32ScVal(newThreshold)],
    strategy: 'source-account',
    summary: `Propose that a recovery needs ${newThreshold} guardian approval${newThreshold === 1 ? '' : 's'}. It replaces any change already proposed, and can be applied after about a day.`,
  }
}

export function cancelThresholdChangeOperation({
  contracts = STELLAR_CONFIG.contracts,
}: {
  contracts?: ContractSet
}): WriteOperation {
  return {
    id: 'cancel-threshold-change',
    contractId: contracts.recoveryManager,
    functionName: 'cancel_threshold_change',
    args: [],
    strategy: 'source-account',
    summary:
      'Cancel the proposed change to the number of guardian approvals a recovery needs.',
  }
}

export function applyThresholdChangeOperation({
  contracts = STELLAR_CONFIG.contracts,
}: {
  contracts?: ContractSet
}): WriteOperation {
  return {
    id: 'apply-threshold-change',
    contractId: contracts.recoveryManager,
    functionName: 'apply_threshold_change',
    args: [],
    strategy: 'source-account',
    summary:
      'Apply the proposed number of guardian approvals a recovery needs. It takes effect at once, for recoveries already open too.',
  }
}

// Guardian freeze and recovery (smart-contracts
// `contracts/recovery_manager/src/lib.rs`, `contracts/smart_account/src/lib.rs`).
// Every one is a `source-account` write: the guardian, the recovery admin or
// whoever sends a permissionless call signs the transaction itself. The
// recovery manager's own calls check `guardian.require_auth()`,
// `caller.require_auth()` or its admin; `finalize_recovery` and the two
// smart account `apply_*` calls check nobody, so anyone may send them.

/** A 32-byte id given as 64 hex characters, with or without `0x`. */
function hexBytes32(value: string, message: string): Buffer {
  const hex = value.replace(/^0x/i, '')
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) throw new Error(message)
  return Buffer.from(hex.toLowerCase(), 'hex')
}

function requestIdScVal(requestId: string): xdr.ScVal {
  return bytesN32ScVal(
    hexBytes32(
      requestId,
      'A recovery request id must be 32 bytes as 64 hex characters.'
    )
  )
}

/**
 * `recovery_manager.request_guardian_freeze(guardian)`: an active guardian
 * (#4015 otherwise) raises the freeze epoch. The treasury is not frozen by
 * this call: `apply_guardian_freeze` on the smart account does that.
 */
export function requestGuardianFreezeOperation({
  guardian,
  contracts = STELLAR_CONFIG.contracts,
}: {
  guardian: string
  contracts?: ContractSet
}): WriteOperation {
  return {
    id: `request-guardian-freeze:${contracts.recoveryManager}:${guardian}`,
    contractId: contracts.recoveryManager,
    functionName: 'request_guardian_freeze',
    args: [addressScVal(guardian)],
    strategy: 'source-account',
    summary: `As guardian ${guardian}, request a freeze of this treasury. It is not frozen until the request is applied, a second transaction anyone may send.`,
  }
}

/**
 * `smart_account.apply_guardian_freeze()`: permissionless. Freezes the
 * treasury when the recovery manager's freeze epoch is above the last one
 * applied (#8012 otherwise).
 */
export function applyGuardianFreezeOperation({
  contracts = STELLAR_CONFIG.contracts,
}: {
  contracts?: ContractSet
}): WriteOperation {
  return {
    id: `apply-guardian-freeze:${contracts.smartAccount}`,
    contractId: contracts.smartAccount,
    functionName: 'apply_guardian_freeze',
    args: [],
    strategy: 'source-account',
    summary:
      'Apply the freeze a guardian requested. Payments, splits and scheduled payments are refused. There is no unfreeze: only a guardian recovery can lift it.',
  }
}

/**
 * `recovery_manager.open_recovery`: the recovery admin or an active guardian
 * (#4015) opens request `requestId`, which installs `newWallet` as the owner
 * and the only signer once finalized and applied. The new rule has no
 * policy: one signer needs none. `earliestLedger` must be at least 17,280
 * ledgers after the ledger the call lands in (#4013), so the caller adds a
 * margin to a ledger it has just read.
 *
 * A recovery replaces the owner and every context rule of the smart account,
 * nothing else: the policy engine and recovery manager keep their admin,
 * and the off-chain registry keeps its creator and names. The summary says
 * so, because the confirm step is the last place to learn it.
 */
export function openRecoveryOperation({
  caller,
  requestId,
  newWallet,
  earliestLedger,
  contracts = STELLAR_CONFIG.contracts,
}: {
  caller: string
  requestId: string
  newWallet: string
  earliestLedger: number
  contracts?: ContractSet
}): WriteOperation {
  return {
    id: `open-recovery:${requestId}`,
    contractId: contracts.recoveryManager,
    functionName: 'open_recovery',
    args: [
      addressScVal(caller),
      requestIdScVal(requestId),
      addressScVal(newWallet),
      xdr.ScVal.scvVec([signerDelegatedScVal(newWallet)]),
      xdr.ScVal.scvMap([]),
      u32ScVal(earliestLedger),
    ],
    strategy: 'source-account',
    summary: `Open a recovery that makes ${newWallet} the owner and the only signer of this treasury: once it is applied, every other signer and rule is removed. It needs the guardians' approvals and can be finalized from ledger ${earliestLedger}, about 24 hours from now. The policy and recovery admins, the registry creator, the limits, the guardians and the names stay with the treasury creator.`,
  }
}

/** `recovery_manager.approve_recovery(request_id, guardian)`, an active
 * guardian only (#4004, #4014), once per request (#4007). */
export function approveRecoveryOperation({
  requestId,
  guardian,
  newOwner,
  contracts = STELLAR_CONFIG.contracts,
}: {
  requestId: string
  guardian: string
  /** The request's `replacement_owner`, named in full in the summary. */
  newOwner: string
  contracts?: ContractSet
}): WriteOperation {
  return {
    id: `approve-recovery:${requestId}:${guardian}`,
    contractId: contracts.recoveryManager,
    functionName: 'approve_recovery',
    args: [requestIdScVal(requestId), addressScVal(guardian)],
    strategy: 'source-account',
    summary: `As guardian ${guardian}, approve recovery request ${requestId.replace(/^0x/i, '').slice(0, 8)}…, which makes ${newOwner} the owner and only signer. The approval counts while this wallet stays an active guardian.`,
  }
}

/** `recovery_manager.cancel_recovery(request_id)`, the recovery admin only.
 * The request stays on chain, cancelled: its id cannot be used again. */
export function cancelRecoveryOperation({
  requestId,
  contracts = STELLAR_CONFIG.contracts,
}: {
  requestId: string
  contracts?: ContractSet
}): WriteOperation {
  return {
    id: `cancel-recovery:${requestId}`,
    contractId: contracts.recoveryManager,
    functionName: 'cancel_recovery',
    args: [requestIdScVal(requestId)],
    strategy: 'source-account',
    summary:
      'Cancel this recovery. The owner and signers stay the same, and the request cannot be reopened.',
  }
}

/** `recovery_manager.finalize_recovery(request_id)`: permissionless, once
 * the live approvals reach the threshold (#4008) and the delay has passed
 * (#4009). It moves nothing on the treasury by itself.
 *
 * Approve, finalize and apply say the new owner becomes the only signer:
 * build them only for a request `isAppShapedRecovery` accepts. */
export function finalizeRecoveryOperation({
  requestId,
  newOwner,
  contracts = STELLAR_CONFIG.contracts,
}: {
  requestId: string
  newOwner: string
  contracts?: ContractSet
}): WriteOperation {
  return {
    id: `finalize-recovery:${requestId}`,
    contractId: contracts.recoveryManager,
    functionName: 'finalize_recovery',
    args: [requestIdScVal(requestId)],
    strategy: 'source-account',
    summary: `Finalize this recovery, which makes ${newOwner} the owner and only signer. The owner and signers change only when it is applied, a second transaction anyone may send.`,
  }
}

/** `smart_account.apply_recovery(request_id)`: permissionless, once the
 * request is finalized (#8009), and once only (#8010). */
export function applyRecoveryOperation({
  requestId,
  newOwner,
  contracts = STELLAR_CONFIG.contracts,
}: {
  requestId: string
  newOwner: string
  contracts?: ContractSet
}): WriteOperation {
  return {
    id: `apply-recovery:${requestId}`,
    contractId: contracts.smartAccount,
    functionName: 'apply_recovery',
    args: [requestIdScVal(requestId)],
    strategy: 'source-account',
    summary: `Apply this finalized recovery: ${newOwner} becomes the treasury's owner and only signer, every other signer and rule is removed, and a freeze is lifted. A pause stays as it is.`,
  }
}

/**
 * `smart_account.cancel_scheduled_payment(intent_id)`: the smart account's
 * own authorization, so a signer of one of its context rules approves it,
 * as a payment. Refused while the treasury is paused (#8002) or frozen
 * (#8003). The intent stays on chain, cancelled.
 */
export function cancelScheduledPaymentOperation({
  intentId,
  contracts = STELLAR_CONFIG.contracts,
}: {
  intentId: string
  contracts?: ContractSet
}): WriteOperation {
  const bytes = hexBytes32(
    intentId,
    'Intent ID must be 32 bytes encoded as 64 hex characters.'
  )
  const hex = bytes.toString('hex')
  return {
    id: `cancel-scheduled-payment:${contracts.smartAccount}:${hex}`,
    contractId: contracts.smartAccount,
    functionName: 'cancel_scheduled_payment',
    args: [bytesN32ScVal(bytes)],
    strategy: 'custom-account',
    summary: `Cancel scheduled payment ${hex.slice(0, 8)}… permanently. It never runs again; payments made now keep working.`,
  }
}

/**
 * A deposit from the connected wallet: the token's own SAC
 * `transfer(from, to, amount)`, which the wallet authorizes as the
 * transaction source. The smart account plays no part. `to` must be the
 * treasury the page shows, whose code the registry verified, never typed.
 */
export function depositOperation({
  token,
  from,
  to,
  amount,
}: {
  token: AssetUnit & { contractId: string }
  from: string
  to: string
  amount: bigint
}): WriteOperation {
  if (amount <= 0n) throw new Error('A deposit must be more than zero.')
  // Full addresses, never a short form: the confirm step is where a swapped
  // treasury or token is caught.
  const exact = formatExactTokenAmount(amount, token.decimals)
  const symbol = tokenSymbol(token.contractId, token)
  const sent = symbol
    ? `${exact} ${symbol}`
    : `${exact} of token ${token.contractId}`
  return {
    id: `deposit:${token.contractId}:${from}:${to}:${amount}`,
    contractId: token.contractId,
    functionName: 'transfer',
    args: [addressScVal(from), addressScVal(to), i128ScVal(amount)],
    strategy: 'source-account',
    summary: `Send ${sent} from your wallet to treasury ${to}.`,
  }
}
