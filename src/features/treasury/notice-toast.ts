import { toast } from 'sonner'

import { STELLAR_CONFIG } from '@/config'
import { buildToastFeedback } from '@/lib/toastFeedback'
import type { SimulationResult } from '@/types'

/**
 * Raises a section's notice as a toast: the `onNotice` every treasury
 * section takes. `buildToastFeedback` folds the diagnostic's first line and
 * an explorer link into it. `null` (a section clearing its notice) shows
 * nothing.
 */
export function showNoticeToast(notice: SimulationResult | null) {
  if (!notice) return
  const feedback = buildToastFeedback(notice, STELLAR_CONFIG.explorerBaseUrl)
  const show =
    feedback.kind === 'success'
      ? toast.success
      : feedback.kind === 'warning'
        ? toast.warning
        : toast.error
  show(feedback.title, {
    description: feedback.description,
    action: feedback.explorerUrl
      ? {
          label: 'View transaction',
          onClick: () => window.open(feedback.explorerUrl as string, '_blank'),
        }
      : undefined,
  })
}
