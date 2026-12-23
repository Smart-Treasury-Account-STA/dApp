import { Check } from 'lucide-react'

import { cn } from '@/lib/utils'

export type WizardStep = 'name' | 'guardians' | 'limits' | 'review' | 'create'

const STEPS: ReadonlyArray<{ id: WizardStep; title: string; hint: string }> = [
  { id: 'name', title: 'Name', hint: 'Treasury name' },
  { id: 'guardians', title: 'Guardians', hint: 'Optional' },
  { id: 'limits', title: 'Payment limits', hint: 'Optional' },
  { id: 'review', title: 'Review', hint: 'Roles and summary' },
  { id: 'create', title: 'Create', hint: 'Wallet approvals' },
]

/** The five wizard steps, as `CreateTreasury.dc.html`: done in green, the
 * current one in the primary colour on a white row, the rest outlined. */
export function Stepper({ current }: { current: WizardStep }) {
  const currentIndex = STEPS.findIndex((step) => step.id === current)
  return (
    <ol className="m-0 flex list-none flex-col gap-1 p-0 max-md:flex-row max-md:overflow-x-auto">
      {STEPS.map((step, index) => {
        const state =
          index < currentIndex
            ? 'done'
            : index === currentIndex
              ? 'current'
              : 'future'
        return (
          <li
            aria-current={state === 'current' ? 'step' : undefined}
            className={cn(
              'flex shrink-0 items-center gap-3 rounded-[10px] px-3 py-2.5',
              state === 'current' && 'bg-card'
            )}
            key={step.id}
          >
            <span
              className={cn(
                'flex size-7 shrink-0 items-center justify-center rounded-full border text-xs font-semibold',
                state === 'done' &&
                  'border-success-border bg-success-soft text-success',
                state === 'current' &&
                  'border-primary bg-primary text-primary-foreground',
                state === 'future' &&
                  'border-step-border bg-card text-muted-foreground'
              )}
            >
              {state === 'done' ? (
                <Check aria-hidden size={13} strokeWidth={3} />
              ) : (
                index + 1
              )}
            </span>
            <span className="flex flex-col">
              <span
                className={cn(
                  'text-sm',
                  state === 'current' ? 'font-semibold' : 'font-medium',
                  state === 'future'
                    ? 'text-muted-foreground'
                    : 'text-foreground'
                )}
              >
                {step.title}
              </span>
              <span className="text-muted-foreground text-xs max-md:hidden">
                {step.hint}
              </span>
            </span>
          </li>
        )
      })}
    </ol>
  )
}
