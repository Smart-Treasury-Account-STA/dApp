'use client'

import { usePathname, useRouter, useSearchParams } from 'next/navigation'

import { PageHeading } from '@/components/shell/page-heading'
import { paymentHref, paymentRoute } from '@/features/payments/payment-route'
import { SeveralPayment } from '@/features/payments/several-payment'
import { SinglePayment } from '@/features/payments/single-payment'
import { PaymentTypeCards } from '@/features/payments/type-cards'
import { ScheduleSection } from '@/features/treasury/components/schedule-section'
import { showNoticeToast } from '@/features/treasury/notice-toast'
import { useTreasurySnapshot } from '@/features/treasury/queries'
import { useTreasuryContext } from '@/features/treasury/treasury-context'
import { useScheduleDraft } from '@/features/treasury/use-schedule-draft'
import { useWallet } from '@/providers/wallet-provider'

/**
 * New payment, as `NewPayment*.dc.html`: the four payment types, then the
 * form of the one in the URL (`?type=`, and `&mode=` for several
 * beneficiaries). Pay now is built; the two "Pay later" cards open the old
 * Schedule section until slice 3 brings their screens.
 */
export function PaymentsPage() {
  const pathname = usePathname()
  const router = useRouter()
  const { type, mode } = paymentRoute(useSearchParams())

  return (
    <>
      <PageHeading>New payment</PageHeading>
      <PaymentTypeCards
        current={type}
        hrefFor={(next) => paymentHref(pathname, next)}
      />
      {/* Keyed by type: a beneficiary or an amount never carries over from
          one form to the other. The amount mode is not part of the key, so
          the rows stay when it changes. */}
      {type === 'single' ? (
        <SinglePayment key="single" />
      ) : type === 'several' ? (
        <SeveralPayment
          key="several"
          mode={mode}
          onModeChange={(next) =>
            router.replace(paymentHref(pathname, 'several', next), {
              scroll: false,
            })
          }
        />
      ) : (
        <PayLater key="later" />
      )}
    </>
  )
}

/** The old Schedule section, with its draft, read as it always was. */
function PayLater() {
  const { contracts } = useTreasuryContext()
  const { wallet } = useWallet()
  // Read with the connected wallet, so the draft is seeded with the policy
  // version the section's own reads see.
  const snapshotQuery = useTreasurySnapshot(wallet.address, contracts)
  const { scheduleDraft, setScheduleDraft } = useScheduleDraft({
    contracts,
    latestLedger: snapshotQuery.data?.latestLedger ?? null,
    policyVersion: snapshotQuery.data?.policyVersion ?? null,
    walletAddress: wallet.address,
  })

  return (
    <ScheduleSection
      contracts={contracts}
      draft={scheduleDraft}
      onDraftChange={setScheduleDraft}
      onNotice={showNoticeToast}
      wallet={wallet}
    />
  )
}
