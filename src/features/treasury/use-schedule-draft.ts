'use client'

import { useEffect, useRef, useState } from 'react'

import { STELLAR_CONFIG } from '@/config'
import { computeLedgerWindow } from '@/features/treasury/drafts'
import type { ContractSet } from '@/lib/env'
import { makeIntentId, makeNonce } from '@/lib/format'
import type { ScheduleDraft } from '@/types'

/**
 * The schedule draft of the old Schedule section, which the Payments
 * page's two "Pay later" cards open until slice 3 replaces it, plus the
 * seed from the live snapshot that keeps it submittable.
 */
export function useScheduleDraft({
  contracts,
  latestLedger,
  policyVersion,
  walletAddress,
}: {
  contracts: ContractSet
  latestLedger: number | null
  policyVersion: number | null
  walletAddress: string | null
}) {
  // The amount is base units, and starts empty: the amount field holds its
  // own default in the asset's unit and writes the base units once the
  // asset's decimals are read. A base-unit default here would assume a
  // scale before the token has stated one.
  const [scheduleDraft, setScheduleDraft] = useState<ScheduleDraft>({
    asset: contracts.defaultAsset,
    destination: STELLAR_CONFIG.defaultDestination,
    amount: '',
    nonce: makeNonce(),
    expectedPolicyVersion: 1,
    intentId: makeIntentId(),
    startLedger: '0',
    endLedger: '0',
    maxExecutions: '1',
    intervalLedgers: '0',
  })

  // Seed the draft's expectedPolicyVersion and ledger window from the live
  // on-chain state the first time it's successfully read for a given
  // wallet, so the operator doesn't have to hand-copy the policy version or
  // click "Use current ledger" before a first "Simulate schedule". Keyed by
  // address (not a one-shot flag) so reconnecting a different wallet
  // resyncs once, but this never clobbers an in-progress manual edit on
  // subsequent refetches of the same wallet's snapshot.
  const syncedAddressRef = useRef<string | null>(null)
  useEffect(() => {
    if (policyVersion === null || latestLedger === null) return
    if (syncedAddressRef.current === walletAddress) return
    syncedAddressRef.current = walletAddress
    setScheduleDraft((draft) => {
      const next = { ...draft, expectedPolicyVersion: policyVersion }
      if (draft.startLedger === '0' && draft.endLedger === '0') {
        const { startLedger, endLedger } = computeLedgerWindow(latestLedger)
        next.startLedger = String(startLedger)
        next.endLedger = String(endLedger)
      }
      return next
    })
  }, [latestLedger, policyVersion, walletAddress])

  return { scheduleDraft, setScheduleDraft }
}
