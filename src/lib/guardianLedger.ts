import { Address, xdr } from '@stellar/stellar-sdk'

/**
 * One guardian's state in `recovery_manager`, read straight from the ledger.
 *
 * The contract's only getter is `is_guardian`, which says neither when a
 * guardian becomes active nor whether its removal is scheduled. Both are
 * plain persistent storage (smart-contracts
 * `contracts/recovery_manager/src/lib.rs`):
 *
 * - `DataKey::Guardian(addr)` holds the ledger the guardian activates at,
 *   written by `add_guardian`;
 * - `DataKey::PendingGuardianRemoval(addr)` holds the ledger its removal may
 *   be applied from, written by `propose_remove_guardian`.
 *
 * This module builds the keys and decodes the entries; `loadGuardianEntries`
 * in `stellarClient.ts` fetches them. Kept free of `@/config` so it stays a
 * pure encoding.
 */
export type GuardianEntry = {
  /** Null when the address is not a guardian. */
  activatesAt: number | null
  /** Null when no removal is scheduled. */
  removalAt: number | null
}

function addressKey(
  recoveryManagerId: string,
  variant: 'Guardian' | 'PendingGuardianRemoval',
  guardian: string
): xdr.LedgerKey {
  return xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(recoveryManagerId).toScAddress(),
      key: xdr.ScVal.scvVec([
        xdr.ScVal.scvSymbol(variant),
        new Address(guardian).toScVal(),
      ]),
      durability: xdr.ContractDataDurability.persistent(),
    })
  )
}

export function guardianLedgerKey(
  recoveryManagerId: string,
  guardian: string
): xdr.LedgerKey {
  return addressKey(recoveryManagerId, 'Guardian', guardian)
}

export function pendingGuardianRemovalLedgerKey(
  recoveryManagerId: string,
  guardian: string
): xdr.LedgerKey {
  return addressKey(recoveryManagerId, 'PendingGuardianRemoval', guardian)
}

/** Both keys of every address, for one `getLedgerEntries` call. */
export function guardianLedgerKeys(
  recoveryManagerId: string,
  guardians: readonly string[]
): xdr.LedgerKey[] {
  return guardians.flatMap((guardian) => [
    guardianLedgerKey(recoveryManagerId, guardian),
    pendingGuardianRemovalLedgerKey(recoveryManagerId, guardian),
  ])
}

/**
 * The ledger number an entry holds. `undefined` (no entry) is `null`. A
 * present value that is not a `u32` throws rather than being guessed at.
 */
export function decodeLedgerSequence(
  entry: xdr.LedgerEntryData | undefined
): number | null {
  if (entry === undefined) return null
  if (entry.switch() !== xdr.LedgerEntryType.contractData()) {
    throw new Error(
      `Expected a contract-data entry, got ${entry.switch().name}.`
    )
  }
  const value = entry.contractData().val()
  if (value.switch() !== xdr.ScValType.scvU32()) {
    throw new Error(
      `Expected a ledger number (u32), got ${value.switch().name}.`
    )
  }
  return value.u32()
}

/**
 * What the ledger holds for each address. The RPC returns only the entries
 * that exist, in no promised order, so each is matched to its key.
 */
export function guardianEntries(
  recoveryManagerId: string,
  guardians: readonly string[],
  found: ReadonlyArray<{ key: xdr.LedgerKey; val: xdr.LedgerEntryData }>
): Record<string, GuardianEntry> {
  const byKey = new Map(
    found.map((entry) => [entry.key.toXDR('base64'), entry.val])
  )
  const read = (key: xdr.LedgerKey) =>
    decodeLedgerSequence(byKey.get(key.toXDR('base64')))
  return Object.fromEntries(
    guardians.map((guardian): [string, GuardianEntry] => [
      guardian,
      {
        activatesAt: read(guardianLedgerKey(recoveryManagerId, guardian)),
        removalAt: read(
          pendingGuardianRemovalLedgerKey(recoveryManagerId, guardian)
        ),
      },
    ])
  )
}
