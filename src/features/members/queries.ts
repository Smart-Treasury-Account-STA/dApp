import { useQuery } from '@tanstack/react-query'

import {
  loadGuardianEntries,
  loadGuardianEventAddresses,
  loadRecipientsAllowed,
} from '@/lib/stellarClient'

/**
 * The Members page's own ledger reads. Their keys sit under `['treasury']`,
 * so a confirmed write, which invalidates that prefix, refetches them.
 */
export const memberKeys = {
  guardianEntries: (recoveryManagerId: string, guardians: readonly string[]) =>
    ['treasury', 'guardianEntries', recoveryManagerId, ...guardians] as const,
  guardianEventAddresses: (recoveryManagerId: string) =>
    ['treasury', 'guardianEventAddresses', recoveryManagerId] as const,
  recipientsAllowed: (policyEngineId: string, recipients: readonly string[]) =>
    ['treasury', 'recipientsAllowed', policyEngineId, ...recipients] as const,
}

/**
 * What the ledger holds for each address, and the ledger it was read at.
 * Refetched every minute while shown: "Active from" and "Removal ready" move
 * with the ledger.
 *
 * The addresses are part of the key, so a list that changes (a guardian
 * named, or found in the events) is a new read. The previous read of the
 * same recovery manager stays in place meanwhile: the rows it covers keep
 * their status and their actions. A read of another treasury is never kept.
 */
export function useGuardianEntries(
  recoveryManagerId: string,
  guardians: readonly string[],
  { enabled = true }: { enabled?: boolean } = {}
) {
  return useQuery({
    queryKey: memberKeys.guardianEntries(recoveryManagerId, guardians),
    queryFn: () => loadGuardianEntries(recoveryManagerId, guardians),
    enabled,
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[2] === recoveryManagerId ? previous : undefined,
    staleTime: 15_000,
    refetchInterval: 60_000,
  })
}

/**
 * The addresses `add_guardian` announced, as far back as the RPC keeps its
 * events. Read only when `enabled`: a treasury whose guardians are all named
 * needs no event request. Every address is a candidate until the ledger read
 * confirms it.
 */
export function useGuardianEventAddresses(
  recoveryManagerId: string,
  enabled: boolean
) {
  return useQuery({
    queryKey: memberKeys.guardianEventAddresses(recoveryManagerId),
    queryFn: () => loadGuardianEventAddresses(recoveryManagerId),
    enabled,
    staleTime: 60_000,
  })
}

/** Whether the policy engine allows payments to each named beneficiary. */
export function useRecipientsAllowed(
  policyEngineId: string,
  recipients: readonly string[]
) {
  return useQuery({
    queryKey: memberKeys.recipientsAllowed(policyEngineId, recipients),
    queryFn: () => loadRecipientsAllowed(policyEngineId, recipients),
    enabled: recipients.length > 0,
    staleTime: 30_000,
  })
}
