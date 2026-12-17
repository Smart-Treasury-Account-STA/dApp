import { StrKey } from '@stellar/stellar-sdk'

/**
 * Field rules shared by the details store (server) and the create wizard
 * (browser). Pure on purpose: it must not import `@/lib/db`, or a client
 * component using these bounds would bundle the database driver.
 */

export const DISPLAY_NAME_MAX = 64

/** Trims a display name and enforces its 1 to 64 character bounds. */
export function normalizeDisplayName(raw: string): string {
  const name = raw.trim()
  if (name.length < 1 || name.length > DISPLAY_NAME_MAX) {
    throw new Error(`Name must be 1 to ${DISPLAY_NAME_MAX} characters.`)
  }
  return name
}

/** True for a G account (ed25519 public key) or a C contract strkey. */
export function isContactAddress(address: string): boolean {
  return (
    StrKey.isValidEd25519PublicKey(address) || StrKey.isValidContract(address)
  )
}
