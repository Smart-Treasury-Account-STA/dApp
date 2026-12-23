'use client'

import { usePathname, useRouter, useSearchParams } from 'next/navigation'

import { PageHeading } from '@/components/shell/page-heading'
import { PayLaterPayment } from '@/features/payments/pay-later-payment'
import { paymentHref, paymentRoute } from '@/features/payments/payment-route'
import { SeveralPayment } from '@/features/payments/several-payment'
import { SinglePayment } from '@/features/payments/single-payment'
import { PaymentTypeCards } from '@/features/payments/type-cards'

/**
 * New payment, as `NewPayment*.dc.html`: the four payment types, then the
 * form of the one in the URL (`?type=`, and `&mode=` for several
 * beneficiaries).
 */
export function PaymentsPage() {
  const pathname = usePathname()
  const router = useRouter()
  const { type, mode } = paymentRoute(useSearchParams())

  // The board's own content gap (28 px); the treasury layout spaces every
  // other page by 24.
  return (
    <div className="flex flex-col gap-7">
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
        <PayLaterPayment key={type} kind={type} />
      )}
    </div>
  )
}
