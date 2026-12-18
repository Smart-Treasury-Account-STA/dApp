import { useQuery } from '@tanstack/react-query'

import { loadGuardianEntries, loadRecipientsAllowed } from '@/lib/stellarClient'

/**
 * The Members page's own ledger reads. Their keys sit under `['treasury']`,
 * so a confirmed write, which invalidates that prefix, refetches them.
 */
export const memberKeys = {
  guardianEntries: (recoveryManagerId: string, guardians: readonly string[]) =>
    ['treasury', 'guardianEntries', recoveryManagerId, ...guardians] as const,
  recipientsAllowed: (policyEngineId: string, recipients: readonly string[]) =>
    ['treasury', 'recipientsAllowed', policyEngineId, ...recipients] as const,
}

/**
 * What the ledger holds for each named guardian, and the ledger it was read
 * at. Refetched every minute while shown: "Active from" and "Removal ready"
 * move with the ledger.
 */
export function useGuardianEntries(
  recoveryManagerId: string,
  guardians: readonly string[]
) {
  return useQuery({
    queryKey: memberKeys.guardianEntries(recoveryManagerId, guardians),
    queryFn: () => loadGuardianEntries(recoveryManagerId, guardians),
    staleTime: 15_000,
    refetchInterval: 60_000,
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
