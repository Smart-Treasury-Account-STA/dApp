'use client'

import { useEffect, useRef, useState } from 'react'

import { STELLAR_CONFIG } from '@/config'
import { computeLedgerWindow } from '@/features/treasury/drafts'
import type { ContractSet } from '@/lib/env'
import { makeIntentId, makeNonce } from '@/lib/format'
import type { PaymentDraft, ScheduleDraft, SplitDraft } from '@/types'

/**
 * The payment, split and schedule drafts, held by whichever page hosts
 * those three sections (the old console, the Payments page), plus the seed
 * from the live snapshot that keeps them submittable.
 */
export function usePaymentDrafts({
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
  // Draft amounts are base units, and start empty: each amount field holds
  // its own default in the asset's unit ("0.5") and writes the base units
  // once the asset's decimals are read. A base-unit default here would
  // assume a scale before the token has stated one.
  const [paymentDraft, setPaymentDraft] = useState<PaymentDraft>({
    asset: contracts.defaultAsset,
    destination: STELLAR_CONFIG.defaultDestination,
    amount: '',
    nonce: makeNonce(),
    expectedPolicyVersion: 1,
  })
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
  const [splitDraft, setSplitDraft] = useState<SplitDraft>({
    asset: contracts.defaultAsset,
    destinations: [
      { destination: STELLAR_CONFIG.defaultDestination, amount: '' },
      { destination: '', amount: '' },
    ],
    nonce: makeNonce(),
    expectedPolicyVersion: 1,
  })

  // Seed both drafts' expectedPolicyVersion, and the schedule draft's ledger
  // window, from the live on-chain state the first time it's successfully
  // read for a given wallet, so the operator doesn't have to hand-copy the
  // policy version from the "Policy version" Metric or click "Use current
  // ledger" before a first "Simulate schedule". Keyed by address (not a
  // one-shot flag) so reconnecting a different wallet resyncs once, but this
  // never clobbers an in-progress manual edit on subsequent refetches of the
  // same wallet's snapshot.
  const syncedPolicyVersionAddressRef = useRef<string | null>(null)
  useEffect(() => {
    if (policyVersion === null || latestLedger === null) return
    if (syncedPolicyVersionAddressRef.current === walletAddress) return
    syncedPolicyVersionAddressRef.current = walletAddress
    setPaymentDraft((draft) => ({
      ...draft,
      expectedPolicyVersion: policyVersion,
    }))
    setSplitDraft((draft) => ({
      ...draft,
      expectedPolicyVersion: policyVersion,
    }))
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

  return {
    paymentDraft,
    setPaymentDraft,
    scheduleDraft,
    setScheduleDraft,
    splitDraft,
    setSplitDraft,
  }
}
