import { StrKey } from '@stellar/stellar-sdk'

import { shortAddress } from '@/lib/display'

/** A beneficiary chosen for a payment. `name` is null for an address
 * pasted by a wallet that cannot read the creator's names. */
export type Beneficiary = { address: string; name: string | null }

/** One row of the beneficiary picker: a named beneficiary and whether the
 * policy engine allows it (`Recipient(addr)`), or that the read is pending
 * or failed. Only `allowed` can be chosen. */
export type PickerRow = {
  address: string
  name: string
  status: 'allowed' | 'not-allowed' | 'checking' | 'unknown'
}

/** The rows whose name or address contains the search, ignoring case. */
export function filterRows(
  rows: readonly PickerRow[],
  query: string
): PickerRow[] {
  const needle = query.trim().toLowerCase()
  if (needle === '') return [...rows]
  return rows.filter(
    (row) =>
      row.name.toLowerCase().includes(needle) ||
      row.address.toLowerCase().includes(needle)
  )
}

/**
 * The search, when it is a whole Stellar address (`G…` account or `C…`
 * contract) that is not among `known` (the rows, and the beneficiaries
 * already added): a wallet that sees no names pays by pasting one. It is
 * offered unchecked; the picker reads `Recipient(addr)` before it can be
 * chosen.
 */
export function pastedAddress(
  query: string,
  known: readonly string[]
): string | null {
  const address = query.trim()
  const valid =
    StrKey.isValidEd25519PublicKey(address) || StrKey.isValidContract(address)
  return valid && !known.includes(address) ? address : null
}

/** The option made active by an arrow key. It stops at both ends; from no
 * active option, down enters at the top and up at the bottom. -1 in an
 * empty list. */
export function moveActive(
  current: number,
  key: 'ArrowDown' | 'ArrowUp',
  count: number
) {
  if (count === 0) return -1
  switch (key) {
    case 'ArrowDown':
      return current < 0 ? 0 : Math.min(current + 1, count - 1)
    case 'ArrowUp':
      return current < 0 ? count - 1 : Math.max(current - 1, 0)
  }
}

/** How a beneficiary is named on the page: its name, or its short address
 * when the wallet sees no name for it. */
export function beneficiaryLabel(beneficiary: Beneficiary): string {
  return beneficiary.name ?? shortAddress(beneficiary.address)
}

/** Why a row cannot be chosen, or null when it can. A failed or pending
 * check is a refusal: paying an address the policy refuses fails on chain,
 * after the signature. */
export function rowReason(status: PickerRow['status']): string | null {
  switch (status) {
    case 'allowed':
      return null
    case 'not-allowed':
      return 'Not added to this treasury: payments to it are refused.'
    case 'unknown':
      return 'Could not check whether this address can be paid.'
    case 'checking':
      return 'Checking this address…'
  }
}
