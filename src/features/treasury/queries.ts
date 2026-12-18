'use client'

import { StrKey } from '@stellar/stellar-sdk'
import { useQueries, useQuery } from '@tanstack/react-query'

import { STELLAR_CONFIG } from '@/config'
import {
  type GuardianStatus,
  plannedStatus,
} from '@/features/treasury/guardian-resume'
import { fetchRelayerJobs } from '@/features/treasury/relayer-client'
import {
  fetchMyTreasuries,
  fetchTreasury,
} from '@/features/treasury/treasuryRegistryClient'
import { resolveAssetUnit } from '@/lib/amount'
import type { ContractSet } from '@/lib/env'
import type { PolicyOperation } from '@/lib/operationRule'
import { relayerJobsPollInterval } from '@/lib/relayer/jobStatus'
import {
  checkIsGuardian,
  loadAssetDecimals,
  loadAssetHolding,
  loadAssetRule,
  loadAssetSymbol,
  loadContextRules,
  loadLedgerClock,
  loadOperationAllowed,
  loadOwner,
  loadRecoveryState,
  loadScheduledIntent,
  loadScheduledIntents,
  loadTreasurySnapshot,
} from '@/lib/stellarClient'
import type { TreasuryAuthority } from '@/types'

// Keyed by both the connected wallet address AND the treasury's own
// smart_account id -- `address` alone identifies which key is reading, not
// which treasury's contracts are being read. One wallet operating more than
// one treasury would otherwise collide on the same cache entry.
export const treasuryKeys = {
  snapshot: (address: string, smartAccountId: string) =>
    ['treasury', 'snapshot', address, smartAccountId] as const,
  rules: (address: string, smartAccountId: string) =>
    ['treasury', 'rules', address, smartAccountId] as const,
  authority: (address: string, smartAccountId: string) =>
    ['treasury', 'authority', address, smartAccountId] as const,
  assetHolding: (address: string, holder: string, assetContractId: string) =>
    ['treasury', 'assetHolding', address, holder, assetContractId] as const,
  // Outside the 'treasury' prefix on purpose: a token's unit is the same for
  // every wallet and treasury, and the writes' blanket invalidation of
  // ['treasury'] must not refetch it.
  assetDecimals: (assetContractId: string) =>
    ['asset', 'decimals', assetContractId] as const,
  assetSymbol: (assetContractId: string) =>
    ['asset', 'symbol', assetContractId] as const,
  scheduledIntents: (address: string, intentRegistryId: string) =>
    ['treasury', 'scheduledIntents', address, intentRegistryId] as const,
  scheduledIntent: (
    address: string,
    intentRegistryId: string,
    intentId: string
  ) =>
    [
      'treasury',
      'scheduledIntent',
      address,
      intentRegistryId,
      intentId,
    ] as const,
  // Outside the 'treasury' prefix: the network's ledger is no treasury's
  // state, and no write changes it.
  ledgerClock: () => ['ledger', 'clock'] as const,
  // Under 'treasury' (unlike the asset unit above): set_asset_rule changes
  // it, and the writes' blanket invalidation of ['treasury'] must refetch it.
  // No wallet in the key -- the read takes no source account.
  assetRule: (policyEngineId: string, assetId: string) =>
    ['treasury', 'assetRule', policyEngineId, assetId] as const,
  operationAllowed: (policyEngineId: string, operation: string) =>
    ['treasury', 'operationAllowed', policyEngineId, operation] as const,
  recoveryState: (recoveryManagerId: string) =>
    ['treasury', 'recoveryState', recoveryManagerId] as const,
  isGuardian: (address: string, recoveryManagerId: string) =>
    ['treasury', 'isGuardian', address, recoveryManagerId] as const,
  // The address asked about, not the asker: the check's source is the owner.
  plannedGuardian: (recoveryManagerId: string, guardian: string) =>
    ['treasury', 'plannedGuardian', recoveryManagerId, guardian] as const,
}

export function useTreasurySnapshot(
  address: string | null,
  contracts: ContractSet = STELLAR_CONFIG.contracts
) {
  return useQuery({
    queryKey: treasuryKeys.snapshot(
      address ?? 'disconnected',
      contracts.smartAccount
    ),
    queryFn: () => loadTreasurySnapshot(address as string, contracts),
    enabled: address !== null,
    staleTime: 10_000,
    refetchInterval: 30_000,
  })
}

/**
 * The query behind `useAssetHolding`, separate so its key and its gate can be
 * checked without rendering.
 *
 * Enabled only once `assetId` is a valid contract address: an asset field the
 * operator is still typing must not fire a read that can only fail.
 */
export function assetHoldingQuery(
  address: string | null,
  contracts: ContractSet,
  assetId: string
) {
  const holder = contracts.smartAccount
  return {
    queryKey: treasuryKeys.assetHolding(
      address ?? 'disconnected',
      holder,
      assetId
    ),
    queryFn: () => loadAssetHolding(address as string, holder, assetId),
    enabled: address !== null && StrKey.isValidContract(assetId),
    staleTime: 15_000,
  }
}

/**
 * The treasury's own balance and authorization for `assetId` — the token
 * contract's gate, which is checked before any policy this project owns and
 * is invisible in `TreasuryStatus`.
 *
 * The holder is always the treasury itself, which is what every payment
 * screen needs: funds leave the smart account, never the connected wallet.
 * Payment and split pass their draft's own asset; the Treasury panel passes
 * the default asset.
 */
export function useAssetHolding(
  address: string | null,
  contracts: ContractSet = STELLAR_CONFIG.contracts,
  assetId: string = contracts.defaultAsset
) {
  return useQuery(assetHoldingQuery(address, contracts, assetId))
}

/**
 * The query behind `useAssetDecimals`: the token's own `decimals()`, read once
 * per asset and kept for the life of the page (a token cannot change it).
 * Disabled until `assetId` is a valid contract address.
 */
export function assetDecimalsQuery(assetId: string) {
  return {
    queryKey: treasuryKeys.assetDecimals(assetId),
    queryFn: () => loadAssetDecimals(assetId),
    enabled: StrKey.isValidContract(assetId),
    staleTime: Infinity,
    gcTime: Infinity,
    retry: 1,
  }
}

/**
 * How many decimal places `assetId`'s amounts carry. Amount fields convert
 * with it; while it is unknown or unreadable they hold no amount at all, so
 * nothing can be submitted on a guessed scale.
 */
export function useAssetDecimals(assetId: string) {
  return useQuery(assetDecimalsQuery(assetId))
}

/** The query behind `useAssetSymbol`, cached like `assetDecimalsQuery`. */
export function assetSymbolQuery(assetId: string) {
  return {
    queryKey: treasuryKeys.assetSymbol(assetId),
    queryFn: () => loadAssetSymbol(assetId),
    enabled: StrKey.isValidContract(assetId),
    staleTime: Infinity,
    gcTime: Infinity,
    retry: 1,
  }
}

/** The unit label for `assetId` ("XLM", "USDC"), or null when the token
 * gives none. Display only: callers fall back to the contract id. */
export function useAssetSymbol(assetId: string) {
  return useQuery(assetSymbolQuery(assetId))
}

/**
 * `assetId`'s unit: its decimals (required to convert any amount) and a
 * label for it. See `resolveAssetUnit`.
 */
export function useAssetUnit(assetId: string) {
  const decimals = useAssetDecimals(assetId)
  const symbol = useAssetSymbol(assetId)
  return resolveAssetUnit(assetId, decimals, symbol.data)
}

/**
 * The query behind `useAssetRule`. Not gated on a wallet: the rule is a
 * ledger read with no source account, so the Security page shows limits
 * before anyone connects. Disabled until both ids are contract addresses.
 */
export function assetRuleQuery(policyEngineId: string, assetId: string) {
  return {
    queryKey: treasuryKeys.assetRule(policyEngineId, assetId),
    queryFn: () => loadAssetRule(policyEngineId, assetId),
    enabled:
      StrKey.isValidContract(policyEngineId) && StrKey.isValidContract(assetId),
    staleTime: 30_000,
  }
}

/**
 * `assetId`'s per-payment rule in the treasury's policy engine. `data` is
 * `null` when the asset has no rule entry: show it as "Not enabled", never
 * as a limit of 0.
 */
export function useAssetRule(policyEngineId: string, assetId: string) {
  return useQuery(assetRuleQuery(policyEngineId, assetId))
}

/**
 * Whether `operation` (`transfer` or `split`) is allowed in the treasury's
 * policy engine. Ledger read, no wallet needed; disabled until the id is set.
 */
export function useOperationAllowed(
  policyEngineId: string,
  operation: PolicyOperation
) {
  return useQuery({
    queryKey: treasuryKeys.operationAllowed(policyEngineId, operation),
    queryFn: () => loadOperationAllowed(policyEngineId, operation),
    enabled: policyEngineId !== '',
    staleTime: 30_000,
  })
}

/**
 * One scheduled payment by id, as `get_intent` returns it. Disabled until
 * there is an id to read; a read that fails is an error, never an empty
 * intent.
 */
export function useScheduledIntent(
  address: string | null,
  contracts: ContractSet,
  intentId: string | null
) {
  return useQuery({
    queryKey: treasuryKeys.scheduledIntent(
      address ?? 'disconnected',
      contracts.intentRegistry,
      intentId ?? 'none'
    ),
    queryFn: () =>
      loadScheduledIntent(address as string, intentId as string, contracts),
    enabled: address !== null && intentId !== null,
    staleTime: 15_000,
    retry: 1,
  })
}

/**
 * The reference for turning a ledger into an estimated date where a day's
 * precision is enough. One entry for the whole app, kept for five minutes:
 * the ledger and the moment it was read are cached together, so an older
 * entry projects the same dates as a fresh one.
 *
 * Not for a ledger that gets signed: those read a fresh one (see
 * `withFreshClock` in the Schedule panel).
 */
export function useLedgerClock() {
  return useQuery({
    queryKey: treasuryKeys.ledgerClock(),
    queryFn: loadLedgerClock,
    staleTime: 5 * 60_000,
    retry: 1,
  })
}

/**
 * The recovery manager's guardian threshold and count. `data` is `null` when
 * it has no instance entry. Disabled until the id is set.
 */
export function useRecoveryState(recoveryManagerId: string) {
  return useQuery({
    queryKey: treasuryKeys.recoveryState(recoveryManagerId),
    queryFn: () => loadRecoveryState(recoveryManagerId),
    enabled: recoveryManagerId !== '',
    staleTime: 30_000,
  })
}

/**
 * Every scheduled payment the registry still has creation events for.
 *
 * Keyed on the registry rather than the smart account: the ids come from that
 * contract's event stream, and two treasuries never share one. Not polled --
 * an intent's state changes only when someone creates, cancels, or executes
 * one, and each of those paths invalidates this key itself.
 */
export function useScheduledIntents(
  address: string | null,
  contracts: ContractSet = STELLAR_CONFIG.contracts
) {
  return useQuery({
    queryKey: treasuryKeys.scheduledIntents(
      address ?? 'disconnected',
      contracts.intentRegistry
    ),
    queryFn: () => loadScheduledIntents(address as string, contracts),
    enabled: address !== null,
    staleTime: 15_000,
  })
}

export function useContextRules(
  address: string | null,
  contracts: ContractSet = STELLAR_CONFIG.contracts
) {
  return useQuery({
    queryKey: treasuryKeys.rules(
      address ?? 'disconnected',
      contracts.smartAccount
    ),
    queryFn: () => loadContextRules(address as string, contracts),
    enabled: address !== null,
    staleTime: 30_000,
  })
}

/**
 * Whether the connected wallet is a guardian of this treasury, for the
 * sidebar's role badges. The wallet is both the address asked about and
 * the simulation's source; disabled while no wallet is connected.
 */
export function useIsGuardian(
  address: string | null,
  contracts: ContractSet = STELLAR_CONFIG.contracts
) {
  return useQuery({
    queryKey: treasuryKeys.isGuardian(
      address ?? 'disconnected',
      contracts.recoveryManager
    ),
    queryFn: () =>
      checkIsGuardian(address as string, address as string, contracts),
    enabled: address !== null,
    staleTime: 30_000,
  })
}

/**
 * Whether each planned guardian is on chain already (`is_guardian` is true
 * from the moment `add_guardian` lands, activation delay included). Unlike
 * `useIsGuardian`, the simulation's source is `owner` (an existing account),
 * so it works for an unfunded G address or a C address. Each answer is
 * `yes` / `no` once read, `loading` meanwhile and `error` when it failed;
 * the caller must trust only `yes` / `no`.
 */
export function usePlannedGuardianStatus(
  owner: string | null,
  addresses: readonly string[],
  contracts: ContractSet
): Record<string, GuardianStatus> {
  return useQueries({
    queries: addresses.map((guardian) => ({
      queryKey: treasuryKeys.plannedGuardian(
        contracts.recoveryManager,
        guardian
      ),
      queryFn: () => checkIsGuardian(owner as string, guardian, contracts),
      enabled: owner !== null,
      staleTime: 15_000,
      retry: 1,
    })),
    combine: (results) =>
      Object.fromEntries(
        addresses.map((guardian, i): [string, GuardianStatus] => [
          guardian,
          plannedStatus(results[i]),
        ])
      ),
  })
}

export function useTreasury(smartAccountId: string | null) {
  return useQuery({
    queryKey: ['treasuries', 'one', smartAccountId ?? 'none'],
    queryFn: () => fetchTreasury(smartAccountId as string),
    enabled: smartAccountId !== null,
    staleTime: Infinity, // A deployed treasury's contract set never changes.
    retry: false,
  })
}

export function useMyTreasuries(ownerAddress: string | null) {
  return useQuery({
    queryKey: ['treasuries', 'mine', ownerAddress ?? 'disconnected'],
    queryFn: () => fetchMyTreasuries(ownerAddress as string),
    enabled: ownerAddress !== null,
    staleTime: 30_000,
  })
}

export function useTreasuryAuthority(
  address: string | null,
  contracts: ContractSet = STELLAR_CONFIG.contracts
) {
  return useQuery<TreasuryAuthority>({
    queryKey: treasuryKeys.authority(
      address ?? 'disconnected',
      contracts.smartAccount
    ),
    queryFn: async () => ({
      owner: await loadOwner(address as string, contracts),
      policyAdminHint: STELLAR_CONFIG.policyAdminHint ?? null,
    }),
    enabled: address !== null,
    staleTime: 30_000,
  })
}

/**
 * The relayer jobs queued for one treasury, shared by the Schedule and
 * Relayer panels (one cache entry, so a queue from either side refreshes
 * the other). Polls while a job can still change: the scheduled run
 * executes jobs server-side, and this is how the console sees it.
 */
export function useRelayerJobs(smartAccountId: string) {
  return useQuery({
    queryKey: ['relayer-jobs', smartAccountId],
    queryFn: () => fetchRelayerJobs(smartAccountId),
    refetchInterval: (query) => relayerJobsPollInterval(query.state.data),
  })
}
