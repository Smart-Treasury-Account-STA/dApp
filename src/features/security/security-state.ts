import type { AssetRule } from '@/lib/assetRule'
import { formatTokenAmount } from '@/lib/display'
import { errorMessage } from '@/lib/errorMessage'
import { explainContractError } from '@/lib/format'

/** A read as the Security page receives it: a TanStack query's `status`
 * and `data`, so a query result can be passed as is. */
export type Read<T> = {
  status: 'pending' | 'error' | 'success'
  data: T | undefined
}

export type LimitRow =
  | { kind: 'loading' }
  /** The rule (or, for an enabled one, the asset's decimals) could not be
   * read: "Could not read this limit", never "Not enabled" and never 0. */
  | { kind: 'unreadable' }
  | { kind: 'not-enabled' }
  | { kind: 'limit'; amount: string }

/**
 * One payment-limit row. A missing rule entry (`null`) and a disabled rule
 * both read "Not enabled": the policy engine refuses the asset either way.
 * A read that failed is its own state, so an RPC error never passes for a
 * limit. Nothing is shown as a limit until the asset's decimals are known.
 */
export function limitRowState(
  rule: Read<AssetRule | null>,
  decimals: Read<number>
): LimitRow {
  if (rule.status === 'error') return { kind: 'unreadable' }
  if (rule.status === 'pending' || rule.data === undefined) {
    return { kind: 'loading' }
  }
  if (rule.data === null || !rule.data.enabled) return { kind: 'not-enabled' }
  if (decimals.status === 'error') return { kind: 'unreadable' }
  if (decimals.data === undefined) return { kind: 'loading' }
  return {
    kind: 'limit',
    amount: formatTokenAmount(rule.data.maxSingleTransfer, decimals.data),
  }
}

/**
 * Who may edit the limits. `set_asset_rule` is gated on the policy engine's
 * admin, fixed at deployment to the treasury's creator (the registry's
 * `ownerAddress`) and never moved by a recovery, so that is the address
 * compared, not the smart account's current owner.
 */
export function limitAccess(
  walletAddress: string | null,
  creatorAddress: string
): 'connect' | 'creator' | 'read-only' {
  if (!walletAddress) return 'connect'
  return walletAddress === creatorAddress ? 'creator' : 'read-only'
}

export type EmergencyAction = 'pause' | 'resume' | 'freeze'

export type EmergencyState =
  | { kind: 'loading' }
  /** The status read failed: offering Pause might hide a needed Resume. */
  | { kind: 'unreadable' }
  /** Nothing to offer anyone: only a guardian recovery lifts a freeze. */
  | { kind: 'frozen' }
  /** No wallet: the actions show, and each asks to connect first. */
  | { kind: 'connect'; actions: EmergencyAction[] }
  | { kind: 'not-owner'; paused: boolean }
  /** The owner could not be read, so nobody can be told they are it. */
  | { kind: 'owner-unknown' }
  | { kind: 'owner'; actions: EmergencyAction[] }

/**
 * What the Emergency controls section offers.
 *
 * `pause`, `unpause` and `freeze` are gated on the smart account's *current*
 * owner (`ownable::enforce_owner_auth`), which a guardian recovery can
 * replace, so `owner` is that on-chain read, not the registry's record.
 */
export function emergencyState({
  owner,
  status,
  walletAddress,
}: {
  owner: Read<string | null>
  status: Read<{ paused: boolean; frozen: boolean }>
  walletAddress: string | null
}): EmergencyState {
  if (status.status === 'error') return { kind: 'unreadable' }
  if (status.data === undefined) return { kind: 'loading' }
  const { paused, frozen } = status.data
  if (frozen) return { kind: 'frozen' }

  const actions: EmergencyAction[] = [paused ? 'resume' : 'pause', 'freeze']
  if (!walletAddress) return { kind: 'connect', actions }

  if (owner.status === 'error') return { kind: 'owner-unknown' }
  if (owner.data === undefined) return { kind: 'loading' }
  if (owner.data === null) return { kind: 'owner-unknown' }
  return owner.data === walletAddress
    ? { kind: 'owner', actions }
    : { kind: 'not-owner', paused }
}

/**
 * A failed write as the operator reads it. A contract's own error code is
 * explained (`explainContractError`), read from the `Error(Contract, #N)`
 * itself so no other number in the message is taken for it; anything else
 * (a refused wallet prompt, a network fault) is passed through as raised.
 */
export function describeWriteError(error: unknown): string {
  const message = errorMessage(error)
  const contractError = /Error\(Contract, #\d+\)/.exec(message)
  if (!contractError) return message
  return explainContractError(contractError[0]) ?? message
}
