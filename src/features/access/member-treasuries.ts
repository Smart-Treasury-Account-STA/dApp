'use client'

import { useMemo } from 'react'

import { useQueries, useQuery } from '@tanstack/react-query'

import { STELLAR_CONFIG } from '@/config'
import { useContextRules, useMyTreasuries } from '@/features/treasury/queries'
import { useSessionFor } from '@/features/treasury/use-treasury-names'
import { apiUrl } from '@/lib/basePath'
import type { ContractSet } from '@/lib/env'
import type { GuardianEntry } from '@/lib/guardianLedger'
import { memberRoles } from '@/lib/shell'
import type { MemberRole } from '@/lib/shell'
import { loadContextRules, loadGuardianEntries } from '@/lib/stellarClient'
import { toContractSet } from '@/lib/treasuryRegistry/types'
import type { TreasuryRecord } from '@/lib/treasuryRegistry/types'
import type { ContextRule } from '@/types'

/**
 * My treasuries "by contacts" (user decision, 2026-12-21): besides the
 * treasuries the wallet created, those whose creator named it a guardian or
 * a signer. The registry only says the creator named it; the chain says
 * whether it holds the role, so each treasury is listed only once a ledger
 * read or the treasury's rules confirm it, with the confirmed roles as pills.
 * A guardian or signer added outside the app has no contact and is not
 * found here.
 */

/** The treasuries not already listed as the wallet's own. */
export function memberCandidates(
  candidates: readonly TreasuryRecord[],
  owned: readonly TreasuryRecord[]
): TreasuryRecord[] {
  const ownedIds = new Set(owned.map((record) => record.smartAccountId))
  return candidates.filter(
    (candidate) => !ownedIds.has(candidate.smartAccountId)
  )
}

type Settled<T> =
  { status: 'fulfilled'; value: T } | { status: 'rejected'; reason: unknown }

/**
 * The roles the chain confirms: Signer when a context rule lists the wallet,
 * Guardian when its `Guardian(wallet)` entry exists (during its activation
 * delay too, as the sidebar's pill). A read that failed confirms nothing,
 * and never takes away what the other one confirmed.
 */
export function confirmedMemberRoles({
  walletAddress,
  guardianEntry,
  rules,
}: {
  walletAddress: string
  guardianEntry: Settled<GuardianEntry | undefined>
  rules: Settled<ContextRule[]>
}): MemberRole[] {
  const roles: MemberRole[] = []
  if (
    rules.status === 'fulfilled' &&
    rules.value.some((rule) => rule.signerAddresses.includes(walletAddress))
  ) {
    roles.push('Signer')
  }
  if (
    guardianEntry.status === 'fulfilled' &&
    guardianEntry.value !== undefined &&
    guardianEntry.value.activatesAt !== null
  ) {
    roles.push('Guardian')
  }
  return roles
}

/**
 * `confirmedMemberRoles`, except that a treasury the chain could not answer
 * for is an error rather than "no role": a failed read never drops a
 * treasury silently, it is counted as one that could not be checked.
 */
export function checkedMemberRoles(
  reads: Parameters<typeof confirmedMemberRoles>[0]
): MemberRole[] {
  const roles = confirmedMemberRoles(reads)
  if (
    roles.length === 0 &&
    (reads.guardianEntry.status === 'rejected' ||
      reads.rules.status === 'rejected')
  ) {
    throw new Error('Could not check this treasury on chain.')
  }
  return roles
}

async function fetchMemberTreasuries(): Promise<TreasuryRecord[]> {
  const response = await fetch(apiUrl('/api/treasuries/member'), {
    cache: 'no-store',
    credentials: 'same-origin',
  })
  if (!response.ok) {
    throw new Error('Could not load the treasuries you sign for or protect.')
  }
  return ((await response.json()) as { treasuries: TreasuryRecord[] })
    .treasuries
}

async function loadMemberRoles(
  record: TreasuryRecord,
  walletAddress: string
): Promise<MemberRole[]> {
  const contracts = toContractSet(record, STELLAR_CONFIG.contracts.defaultAsset)
  const [guardian, rules] = await Promise.allSettled([
    loadGuardianEntries(contracts.recoveryManager, [walletAddress]).then(
      (read) => read.entries[walletAddress]
    ),
    loadContextRules(walletAddress, contracts),
  ])
  return checkedMemberRoles({
    walletAddress,
    guardianEntry: guardian,
    rules,
  })
}

export type MemberTreasury = { record: TreasuryRecord; roles: MemberRole[] }

/**
 * Where the listing stands: `off` without a live session (nothing is
 * asked), `loading` while the server or a chain check has not answered,
 * `error` when the server list could not be read, `ready` otherwise.
 * `unchecked` counts the treasuries whose chain check failed.
 */
export type MemberListing = {
  status: 'off' | 'loading' | 'error' | 'ready'
  treasuries: MemberTreasury[]
  unchecked: number
}

/**
 * The treasuries the wallet signs for or protects, confirmed on chain. Read
 * through the wallet session, like the names: the contacts are the
 * creator's list, so the server answers only for the session's own wallet.
 * Its key sits under `['names']`, so opening a session loads it. A failed
 * read never touches the owned list.
 */
export function useMemberTreasuries(
  walletAddress: string | null,
  owned: readonly TreasuryRecord[]
): MemberListing {
  const { active } = useSessionFor(walletAddress)
  const enabled = active && walletAddress !== null
  const candidatesQuery = useQuery({
    queryKey: ['names', 'member-treasuries', walletAddress],
    queryFn: fetchMemberTreasuries,
    enabled,
    retry: false,
    staleTime: 60_000,
  })
  const candidates =
    enabled && candidatesQuery.data
      ? memberCandidates(candidatesQuery.data, owned)
      : []
  const checks = useQueries({
    queries: candidates.map((record) => ({
      queryKey: [
        'treasury',
        'memberRoles',
        record.smartAccountId,
        walletAddress,
      ],
      queryFn: () => loadMemberRoles(record, walletAddress as string),
      enabled,
      retry: 1,
      staleTime: 60_000,
    })),
    combine: (results) => ({
      treasuries: results.flatMap((result, index) =>
        result.data && result.data.length > 0
          ? [{ record: candidates[index], roles: result.data }]
          : []
      ),
      pending: results.some((result) => result.isPending),
      unchecked: results.filter((result) => result.isError).length,
    }),
  })
  if (!enabled) return { status: 'off', treasuries: [], unchecked: 0 }
  if (candidatesQuery.isError) {
    return { status: 'error', treasuries: [], unchecked: 0 }
  }
  return {
    status: candidatesQuery.isPending || checks.pending ? 'loading' : 'ready',
    treasuries: checks.treasuries,
    unchecked: checks.unchecked,
  }
}

/** A treasury as My treasuries and the sidebar switcher list it. */
export type ListedTreasury = {
  record: TreasuryRecord
  /** Owner for the wallet's own (Signer is added once the chain says so,
   * `useListedRoles`); the confirmed roles for the others. */
  roles: readonly MemberRole[]
  owned: boolean
}

const OWNER_ROLES: readonly MemberRole[] = ['Owner']

/** The wallet's own treasuries first, then those it signs for or protects. */
export function listedTreasuries(
  owned: readonly TreasuryRecord[],
  members: readonly MemberTreasury[]
): ListedTreasury[] {
  return [
    ...owned.map((record) => ({ record, roles: OWNER_ROLES, owned: true })),
    ...members.map(({ record, roles }) => ({ record, roles, owned: false })),
  ]
}

const NO_TREASURIES: readonly TreasuryRecord[] = []

/**
 * Every treasury My treasuries lists for the wallet: the registry's own
 * list and the member listing, from the same queries wherever it is used.
 */
export function useListedTreasuries(walletAddress: string | null) {
  const ownedQuery = useMyTreasuries(walletAddress)
  const owned = ownedQuery.data ?? NO_TREASURIES
  const members = useMemberTreasuries(walletAddress, owned)
  const listed = useMemo(
    () => listedTreasuries(owned, members.treasuries),
    [owned, members.treasuries]
  )
  return { ownedQuery, members, listed }
}

/**
 * A listed treasury's roles. On the wallet's own, Owner, and Signer once its
 * rules list the wallet (the sidebar's read, one cache entry): the creator
 * is the first signer, but a signer can be removed, so only the chain says.
 * A failed read leaves Owner alone.
 */
export function useListedRoles(
  entry: ListedTreasury,
  walletAddress: string | null,
  contracts: ContractSet
): readonly MemberRole[] {
  const rules = useContextRules(entry.owned ? walletAddress : null, contracts)
  if (!entry.owned) return entry.roles
  return memberRoles({
    walletAddress,
    ownerAddress: entry.record.ownerAddress,
    rules: rules.data,
    isGuardian: undefined,
  })
}
