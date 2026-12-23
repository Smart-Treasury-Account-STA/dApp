'use client'

import { useInfiniteQuery, useQuery } from '@tanstack/react-query'

import { fetchActivity, fetchUpcoming } from '@/features/records/records-client'
import type { ActivityFilter } from '@/features/records/records-client'
import {
  shouldRetryUpcoming,
  upcomingRetryDelay,
} from '@/features/records/upcoming-retry'

/**
 * The record reads, under one root per treasury so a write can refresh
 * them all. `viewer` is the connected wallet: what the routes return
 * depends on its session (names, references), so a change of wallet is a
 * new read. A session opened or closed refreshes `['records']` too
 * (`SESSION_QUERY_KEYS`).
 */
export const recordKeys = {
  all: (smartAccountId: string) => ['records', smartAccountId] as const,
  upcoming: (smartAccountId: string, viewer: string | null) =>
    ['records', smartAccountId, 'upcoming', viewer] as const,
  activity: (
    smartAccountId: string,
    viewer: string | null,
    filter: ActivityFilter
  ) => ['records', smartAccountId, 'activity', viewer, filter] as const,
}

/** Upcoming payments and the committed totals. Public: no session needed.
 * A "still loading" answer is retried after its `Retry-After` and stays
 * a pending query (or keeps the last data), never an error. */
export function useUpcoming(smartAccountId: string, viewer: string | null) {
  return useQuery({
    queryKey: recordKeys.upcoming(smartAccountId, viewer),
    queryFn: () => fetchUpcoming(smartAccountId),
    retry: shouldRetryUpcoming,
    retryDelay: upcomingRetryDelay,
    staleTime: 30_000,
    refetchInterval: 60_000,
  })
}

/** The treasury's activity, newest first, 50 at a time. The creator's
 * only: `enabled` is false for anyone else. */
export function useActivity({
  enabled,
  filter,
  smartAccountId,
  viewer,
}: {
  enabled: boolean
  filter: ActivityFilter
  smartAccountId: string
  viewer: string | null
}) {
  return useInfiniteQuery({
    queryKey: recordKeys.activity(smartAccountId, viewer, filter),
    queryFn: ({ pageParam }) =>
      fetchActivity(smartAccountId, { filter, before: pageParam }),
    initialPageParam: null as { occurredAt: string; id: string } | null,
    getNextPageParam: (page) => page.nextBefore,
    enabled,
    retry: false,
    staleTime: 30_000,
  })
}
