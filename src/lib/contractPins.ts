/**
 * The contract code this dApp trusts, pinned per network. **The one module
 * to edit when the factory is redeployed** (or a new contract build is
 * published): every code check reads from here, and so does
 * `scripts/verify-registered-treasuries.mjs`.
 *
 * Why pin at all: a treasury's own instance storage names the contracts it is
 * wired to (`verify.ts`), but a `smart_account` built from someone else's
 * code can say anything it likes there. The executable WASM hash cannot be
 * forged -- it is the SHA-256 of the code the network runs -- and none of
 * these contracts can replace its own code (no `update_current_contract_wasm`
 * exists in `contracts/`), so a hash checked once stays true.
 *
 * This file deliberately imports nothing: the read-only verification script
 * loads it with plain Node (type stripping), which cannot resolve the `@/`
 * alias or survive `src/config.ts`'s import-time env validation.
 */

export type TreasuryRole =
  | 'smartAccount'
  | 'policyEngine'
  | 'intentRegistry'
  | 'recoveryManager'
  | 'transferAdapter'
  | 'splitAdapter'

export type PinnedNetwork = 'mainnet' | 'testnet'

export const TREASURY_ROLES: readonly TreasuryRole[] = [
  'smartAccount',
  'policyEngine',
  'intentRegistry',
  'recoveryManager',
  'transferAdapter',
  'splitAdapter',
]

/** smart-contracts `docs/MAINNET_DEPLOYMENT.md` §3, verbatim. Every
 * mainnet treasury and the mainnet factory read back exactly these
 * (read-only survey, ledger 65,772,068, 2026-12-01). */
const PUBLISHED: Record<TreasuryRole, string> = {
  smartAccount:
    '886bcd312f3cf973a8a037479ebf9febe57139e63f109947acce20bd835f3a76',
  policyEngine:
    'f05348d6cbe90796c2b89296697f340d2fba6a1b070f3830f17edf32c2cb8eb8',
  intentRegistry:
    '43567e68bc87211cbdcd08a13e8a6de094ed978261b59b07d942a831ce527b70',
  recoveryManager:
    '0eb4038ea129be586d5b324c62c672c8203547b61146f17452693e587a9f92d8',
  transferAdapter:
    '785870924ad04930512a5494cbf442b159c912a1f233491d1b0f696fe19f4dae',
  splitAdapter:
    'e32ad0c7bf83d265848adc2ee4874aa0b3d27fb9b97558c4f8753b40a0ba329b',
}

/**
 * Every hash a treasury's contract may run, per network and role.
 *
 * Testnet accepts one older build on top of the published one: the code
 * `account_factory` deployed before smart-contracts
 * `docs/TESTNET_FACTORY_DEPLOYMENT.md` §13.1 repointed it (§2 of that doc;
 * still live at `CDD2WLAD…2ZRZ`). Any testnet treasury deployed through
 * this dApp before §13.1 carries it, and the registry was not readable when
 * these pins were written. The reduced-delay test build of §14
 * (`79e38df0…`, `072c0d9d…`) is deliberately absent: that doc says no real
 * deployment should ever use it.
 */
export const EXPECTED_WASM_HASHES: Record<
  PinnedNetwork,
  Record<TreasuryRole, readonly string[]>
> = {
  mainnet: {
    smartAccount: [PUBLISHED.smartAccount],
    policyEngine: [PUBLISHED.policyEngine],
    intentRegistry: [PUBLISHED.intentRegistry],
    recoveryManager: [PUBLISHED.recoveryManager],
    transferAdapter: [PUBLISHED.transferAdapter],
    splitAdapter: [PUBLISHED.splitAdapter],
  },
  testnet: {
    smartAccount: [
      PUBLISHED.smartAccount,
      'd39eb5bdb86b78dfcfd23682f50740615555b042c0c6f34a19fb2e830c5fb03c',
    ],
    policyEngine: [PUBLISHED.policyEngine],
    intentRegistry: [PUBLISHED.intentRegistry],
    recoveryManager: [PUBLISHED.recoveryManager],
    transferAdapter: [
      PUBLISHED.transferAdapter,
      '0b6552600b480467c835467f4a2afb5385fa0fb71cb48369ecfc87f190568ab2',
    ],
    splitAdapter: [
      PUBLISHED.splitAdapter,
      '3b8effbc2cc2bfcad697d677a5fc29e48eb6c325a31941e65c6eb54ffc995686',
    ],
  },
}

/**
 * The factory a deploy may go through, and the hashes it must currently
 * hand out. The id is pinned as well as the hashes: the factory's admin
 * can repoint `set_wasm_hashes` at will (triage F0: the mainnet admin key
 * is exposed), so the dApp checks both before every `deploy_account`.
 * Testnet values are the live `get_wasm_hashes` of `CAQQTRRY…GUZO`, read
 * 2026-12-01; they equal the mainnet set.
 */
export const EXPECTED_FACTORY: Record<
  PinnedNetwork,
  { id: string; wasmHashes: Record<TreasuryRole, string> }
> = {
  mainnet: {
    id: 'CCFIPN4TIF5XOJ7SZCQNET7YSXUXS7ERLJHX3JHNVZPTJTFI4HTKQAAV',
    wasmHashes: PUBLISHED,
  },
  testnet: {
    id: 'CAQQTRRYNXIQGFVNCTMTBJDXW3PN7O44KPT7GWCCE4FRKTOHDBCWGUZO',
    wasmHashes: PUBLISHED,
  },
}

const MAINNET_PASSPHRASE = 'Public Global Stellar Network ; September 2015'

/**
 * Which pin set applies to this deployment. Reads the same variable
 * `STELLAR_CONFIG.networkPassphrase` is validated from (directly, to keep
 * this module import-free; Next inlines it in client bundles). Anything
 * but the public passphrase -- futurenet, a local quickstart -- gets the
 * testnet pins, the same two-way split `toNetworkConfig` hands the SDK.
 */
export function currentNetwork(): PinnedNetwork {
  const passphrase = process.env.NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE ?? ''
  return passphrase.trim() === MAINNET_PASSPHRASE ? 'mainnet' : 'testnet'
}
