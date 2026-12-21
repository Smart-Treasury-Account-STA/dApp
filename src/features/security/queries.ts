import { useQuery } from '@tanstack/react-query'

import type { ContractSet } from '@/lib/env'
import {
  loadFreezeRead,
  loadPausedSince,
  loadRecoveryRequests,
  loadRevocableSchedules,
} from '@/lib/securityReads'

/**
 * The Security page's own chain reads. Their keys sit under `['treasury']`,
 * so a confirmed write, which invalidates that prefix, refetches them.
 */
export const securityKeys = {
  recoveryRequests: (smartAccountId: string, recoveryManagerId: string) =>
    [
      'treasury',
      'recoveryRequests',
      smartAccountId,
      recoveryManagerId,
    ] as const,
  freeze: (smartAccountId: string, recoveryManagerId: string) =>
    ['treasury', 'guardianFreeze', smartAccountId, recoveryManagerId] as const,
  pausedSince: (smartAccountId: string) =>
    ['treasury', 'pausedSince', smartAccountId] as const,
  revocable: (
    smartAccountId: string,
    source: string,
    relayerIntentIds: readonly string[]
  ) =>
    [
      'treasury',
      'revocableSchedules',
      smartAccountId,
      source,
      ...relayerIntentIds,
    ] as const,
}

/** Every recovery request the app can find, refetched every minute while
 * shown: approvals and the delay move without this page writing. */
export function useRecoveryRequests(contracts: ContractSet) {
  return useQuery({
    queryKey: securityKeys.recoveryRequests(
      contracts.smartAccount,
      contracts.recoveryManager
    ),
    queryFn: () =>
      loadRecoveryRequests({
        smartAccountId: contracts.smartAccount,
        recoveryManagerId: contracts.recoveryManager,
      }),
    staleTime: 15_000,
    refetchInterval: 60_000,
  })
}

/** The recovery admin and the two guardian freeze epochs. */
export function useFreezeRead(contracts: ContractSet) {
  return useQuery({
    queryKey: securityKeys.freeze(
      contracts.smartAccount,
      contracts.recoveryManager
    ),
    queryFn: () =>
      loadFreezeRead({
        smartAccountId: contracts.smartAccount,
        recoveryManagerId: contracts.recoveryManager,
      }),
    staleTime: 15_000,
    refetchInterval: 60_000,
  })
}

/** When the current pause started, read only while paused. */
export function usePausedSince(smartAccountId: string, paused: boolean) {
  return useQuery({
    queryKey: securityKeys.pausedSince(smartAccountId),
    queryFn: () => loadPausedSince(smartAccountId),
    enabled: paused,
    staleTime: 5 * 60_000,
  })
}

/** The scheduled payments a revoke considers. Read only when the Revoke row
 * can show: the read simulates `get_intent` once per schedule. */
export function useRevocableSchedules({
  contracts,
  enabled,
  relayerIntentIds,
  source,
}: {
  contracts: ContractSet
  enabled: boolean
  relayerIntentIds: readonly string[]
  source: string
}) {
  return useQuery({
    queryKey: securityKeys.revocable(
      contracts.smartAccount,
      source,
      relayerIntentIds
    ),
    queryFn: () =>
      loadRevocableSchedules({
        sourceAddress: source,
        relayerIntentIds,
        contracts,
      }),
    enabled,
    staleTime: 30_000,
  })
}
