import type { TreasuryRole } from '@/lib/contractPins'
import type { ContractSet } from '@/lib/env'

export type TreasuryRecord = {
  smartAccountId: string
  policyEngineId: string
  intentRegistryId: string
  recoveryManagerId: string
  transferAdapterId: string
  splitAdapterId: string
  ownerAddress: string
  executorAddress: string
  deployTxHash: string
  createdAt: string
}

export type ContactRole = 'guardian' | 'signer' | 'beneficiary'

/** A name attached, off-chain, to an address of a treasury. */
export type TreasuryContact = {
  address: string
  role: ContactRole
  name: string
}

export type ContactInput = TreasuryContact

/**
 * What a contact write did: `limit` means a role of the batch would pass its
 * limit, and nothing was stored.
 */
export type ContactWriteOutcome = 'stored' | 'limit'

export type CreateTreasuryInput = {
  smartAccountId: string
  policyEngineId: string
  intentRegistryId: string
  recoveryManagerId: string
  transferAdapterId: string
  splitAdapterId: string
  ownerAddress: string
  executorAddress: string
  deployTxHash: string
}

/**
 * Maps a stored record to the `ContractSet` shape the read/write layer
 * (`stellarClient.ts`, `treasuryWrites.ts`) expects. Pure and dependency-free
 * (no `node:fs/promises`, unlike `treasuryRegistry/store.ts`) specifically so
 * client components can import it directly. `defaultAsset` isn't part of
 * `account_factory.deploy_account`'s `DeployedAccount` return value -- this
 * dApp drives one configured asset at a time, so every treasury shares the
 * globally configured one. A deliberate scope assumption, not a bug.
 */
export function toContractSet(
  record: TreasuryRecord,
  defaultAsset: string
): ContractSet {
  return {
    smartAccount: record.smartAccountId,
    policyEngine: record.policyEngineId,
    intentRegistry: record.intentRegistryId,
    recoveryManager: record.recoveryManagerId,
    transferAdapter: record.transferAdapterId,
    splitAdapter: record.splitAdapterId,
    defaultAsset,
  }
}

/** The six contract ids of a stored record, keyed by role, as the code
 * check (`verifyTreasuryCode`) takes them. */
export function toTreasuryLinks(
  record: TreasuryRecord
): Record<TreasuryRole, string> {
  return {
    smartAccount: record.smartAccountId,
    policyEngine: record.policyEngineId,
    intentRegistry: record.intentRegistryId,
    recoveryManager: record.recoveryManagerId,
    transferAdapter: record.transferAdapterId,
    splitAdapter: record.splitAdapterId,
  }
}
