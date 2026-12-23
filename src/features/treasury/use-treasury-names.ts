'use client'

import { useCallback } from 'react'

import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { QueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'

import {
  ensureRelayerSession,
  fetchRelayerSessionState,
} from '@/features/treasury/relayer-client'
import {
  fetchMyTreasuryNames,
  fetchTreasuryDetails,
} from '@/features/treasury/treasuryRegistryClient'
import { sessionActiveFor } from '@/lib/shell'
import { signMessage } from '@/lib/wallet'

/**
 * Names are off-chain and readable only through the wallet session, so every
 * names query below is enabled only with a live session for the connected
 * address. A failed read (401, 403, 404, 502) is not retried and never
 * breaks a page: the caller falls back to short addresses.
 */

/** What a newly opened session changes: the probe, every name read, and
 * the payment records, whose names and references follow the session. */
export const SESSION_QUERY_KEYS = [
  ['session'],
  ['names'],
  ['create', 'relayer-session'],
  ['records'],
] as const

/** Call wherever a wallet session has just been opened. */
export function invalidateSessionQueries(queryClient: QueryClient) {
  return Promise.all(
    SESSION_QUERY_KEYS.map((queryKey) =>
      queryClient.invalidateQueries({ queryKey })
    )
  )
}

export function useSessionFor(address: string | null) {
  const queryClient = useQueryClient()
  const query = useQuery({
    queryKey: ['session', address],
    // Throws on a failed read, so the last good answer survives a hiccup.
    queryFn: fetchRelayerSessionState,
    enabled: address !== null,
    staleTime: 30_000,
  })
  const active = sessionActiveFor(query.data, address)

  /** Opens the session (one wallet prompt), then loads the names. Errors
   * are shown as a toast, never thrown out of a click handler. */
  const open = useCallback(async () => {
    if (!address) return
    try {
      await ensureRelayerSession(address, (message) =>
        signMessage(message, address)
      )
      await invalidateSessionQueries(queryClient)
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : 'Could not show the names.'
      )
    }
  }, [address, queryClient])

  return { active, available: query.data?.available === true, open }
}

export function useMyTreasuryNames(address: string | null) {
  const { active } = useSessionFor(address)
  return useQuery({
    queryKey: ['names', 'mine', address],
    queryFn: fetchMyTreasuryNames,
    enabled: active,
    retry: false,
    staleTime: 60_000,
    // Cached names are never shown once the session has lapsed.
    select: (data) => (active ? data : undefined),
  })
}

export function useTreasuryDetails(
  smartAccountId: string,
  address: string | null
) {
  const { active } = useSessionFor(address)
  return useQuery({
    queryKey: ['names', 'one', smartAccountId, address],
    queryFn: () => fetchTreasuryDetails(smartAccountId),
    enabled: active,
    retry: false,
    staleTime: 60_000,
    select: (data) => (active ? data : undefined),
  })
}
