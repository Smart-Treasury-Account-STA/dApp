import { Suspense } from 'react'

import { MembersPage } from '@/features/members/members-page'

/** `?add=…` is read from the URL (`useSearchParams`), so the page waits for
 * it under its own boundary, as Payments does. */
export default function Page() {
  return (
    <Suspense
      fallback={<p className="text-muted-foreground text-sm">Loading…</p>}
    >
      <MembersPage />
    </Suspense>
  )
}
