'use client'

import { PageHeading } from '@/components/shell/page-heading'
import { PaymentSection } from '@/features/treasury/components/payment-section'
import { ScheduleSection } from '@/features/treasury/components/schedule-section'
import { SplitSection } from '@/features/treasury/components/split-section'
import { showNoticeToast } from '@/features/treasury/notice-toast'
import { useTreasurySnapshot } from '@/features/treasury/queries'
import { useTreasuryContext } from '@/features/treasury/treasury-context'
import { usePaymentDrafts } from '@/features/treasury/use-payment-drafts'
import { useWallet } from '@/providers/wallet-provider'

/**
 * Pay now, split and schedule. Until slices 2 and 3 bring the mockups'
 * payment flows, this hosts the console's own three sections, with their
 * drafts held here as the console holds them.
 */
export default function PaymentsPage() {
  const { contracts } = useTreasuryContext()
  const { wallet } = useWallet()
  // Read as the console does (with the connected wallet), so the drafts are
  // seeded with the policy version the sections' own reads see.
  const snapshotQuery = useTreasurySnapshot(wallet.address, contracts)
  const drafts = usePaymentDrafts({
    contracts,
    latestLedger: snapshotQuery.data?.latestLedger ?? null,
    policyVersion: snapshotQuery.data?.policyVersion ?? null,
    walletAddress: wallet.address,
  })

  return (
    <>
      <PageHeading>New payment</PageHeading>
      <PaymentSection
        contracts={contracts}
        draft={drafts.paymentDraft}
        onDraftChange={drafts.setPaymentDraft}
        onNotice={showNoticeToast}
        wallet={wallet}
      />
      <SplitSection
        contracts={contracts}
        draft={drafts.splitDraft}
        onDraftChange={drafts.setSplitDraft}
        onNotice={showNoticeToast}
        wallet={wallet}
      />
      <ScheduleSection
        contracts={contracts}
        draft={drafts.scheduleDraft}
        onDraftChange={drafts.setScheduleDraft}
        onNotice={showNoticeToast}
        wallet={wallet}
      />
    </>
  )
}
