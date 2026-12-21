import { Suspense } from 'react'

import { PaymentsPage } from '@/features/payments/payments-page'

/** The payment type is read from the URL (`useSearchParams`), so the page
 * waits for it under its own boundary. */
export default function Page() {
  return (
    <Suspense
      fallback={<p className="text-muted-foreground text-sm">Loading…</p>}
    >
      <PaymentsPage />
    </Suspense>
  )
}
