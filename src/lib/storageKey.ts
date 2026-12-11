/**
 * The name of a contract instance-storage key.
 *
 * The contracts key their instance storage with `#[contracttype]` enums. A
 * unit variant (`DataKey::IntentRegistry`) encodes as a one-symbol vec, and a
 * variant carrying a symbol (`DataKey::Adapter(symbol_short!("transfer"))`)
 * as a two-symbol vec; a bare symbol is accepted too. `scValToNative` turns
 * the first into `['IntentRegistry']`, so comparing its result with a string
 * is always false -- this gives `'IntentRegistry'` and `'Adapter/transfer'`,
 * the same names `scripts/verify-registered-treasuries.mjs` uses. Anything
 * else (a vec holding a non-symbol, an empty vec, a number) is null.
 *
 * Free of runtime imports on purpose: `scripts/reconcile-relayer-jobs.mjs`
 * loads this file directly with Node's type stripping, outside the Next.js
 * build and its `@/` aliases.
 */
import type { xdr } from '@stellar/stellar-sdk'

export function storageKeyName(val: xdr.ScVal): string | null {
  switch (val.switch().name) {
    case 'scvSymbol':
      return val.sym().toString()
    case 'scvVec': {
      const items = val.vec() ?? []
      if (items.length === 0) return null
      const parts: string[] = []
      for (const item of items) {
        if (item.switch().name !== 'scvSymbol') return null
        parts.push(item.sym().toString())
      }
      return parts.join('/')
    }
    default:
      return null
  }
}
