import { useQuery } from '@tanstack/react-query'

import { fetchRelayerSessionState } from '@/features/treasury/relayer-client'
import { requireFactoryConfig } from '@/lib/deployAccount'
import { assertFactoryUnchanged } from '@/lib/factoryCheck'

/**
 * Whether sign-in works here and whether this wallet already has a session.
 * A failed read is an error, never "not configured", and the last good answer
 * survives a failed refetch. Not refetched on focus: it is refreshed by the
 * session invalidation when a session opens.
 */
export function useRelayerSessionProbe() {
  return useQuery({
    queryKey: ['create', 'relayer-session'],
    queryFn: fetchRelayerSessionState,
    retry: false,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  })
}

/**
 * The pre-deploy factory check, run when Review opens: the configured factory
 * must be the published one and still hand out the published code. Succeeds
 * with `true`; a mismatch or an unreadable factory is the query's error.
 */
export function useFactoryCheck(source: string) {
  return useQuery({
    queryKey: ['create', 'factory-check', source],
    queryFn: async () => {
      const { accountFactoryId } = requireFactoryConfig()
      await assertFactoryUnchanged(accountFactoryId, source)
      return true
    },
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  })
}
