import { Address, xdr } from '@stellar/stellar-sdk'

/**
 * Whether `policy_engine` allows payments to an address, read straight from
 * the ledger.
 *
 * `set_recipient_allowed` writes a bool under `DataKey::Recipient(addr)` in
 * persistent storage (smart-contracts `contracts/policy_engine/src/lib.rs`)
 * and there is no getter, nor any way to list the allowed addresses. Like
 * `operationRule.ts`, this builds the key and decodes the entry;
 * `loadRecipientsAllowed` in `stellarClient.ts` fetches them. Kept free of
 * `@/config` so it stays a pure encoding.
 */
export function recipientLedgerKey(
  policyEngineId: string,
  recipient: string
): xdr.LedgerKey {
  return xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(policyEngineId).toScAddress(),
      key: xdr.ScVal.scvVec([
        xdr.ScVal.scvSymbol('Recipient'),
        new Address(recipient).toScVal(),
      ]),
      durability: xdr.ContractDataDurability.persistent(),
    })
  )
}

/**
 * Decodes the entry `recipientLedgerKey` points at. `undefined` (no entry) is
 * `false`: an address never allowed is refused. A present value that is not a
 * bool throws rather than being guessed at.
 */
export function decodeRecipientAllowed(
  entry: xdr.LedgerEntryData | undefined
): boolean {
  if (entry === undefined) return false
  if (entry.switch() !== xdr.LedgerEntryType.contractData()) {
    throw new Error(
      `Expected a recipient contract-data entry, got ${entry.switch().name}.`
    )
  }
  const value = entry.contractData().val()
  if (value.switch() !== xdr.ScValType.scvBool()) {
    throw new Error(
      `Expected the recipient flag to be a bool, got ${value.switch().name}.`
    )
  }
  return value.b()
}

/**
 * Whether each address is allowed. The RPC returns only the entries that
 * exist, in no promised order, so each is matched to its key.
 */
export function recipientsAllowed(
  policyEngineId: string,
  recipients: readonly string[],
  found: ReadonlyArray<{ key: xdr.LedgerKey; val: xdr.LedgerEntryData }>
): Record<string, boolean> {
  const byKey = new Map(
    found.map((entry) => [entry.key.toXDR('base64'), entry.val])
  )
  return Object.fromEntries(
    recipients.map((recipient): [string, boolean] => [
      recipient,
      decodeRecipientAllowed(
        byKey.get(recipientLedgerKey(policyEngineId, recipient).toXDR('base64'))
      ),
    ])
  )
}
