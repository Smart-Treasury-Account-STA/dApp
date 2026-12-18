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

/** The five wizard steps: done in green, the current one in the primary
 * colour, the rest outlined. */
export function Stepper({ current }: { current: WizardStep }) {
  const currentIndex = STEPS.findIndex((step) => step.id === current)
  return (
    <ol className="m-0 flex list-none flex-col gap-1 p-0 max-md:flex-row max-md:gap-3 max-md:overflow-x-auto">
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
            className="flex items-center gap-3 py-2"
            key={step.id}
          >
            <span
              className={cn(
                'flex size-8 shrink-0 items-center justify-center rounded-full text-[13px] font-semibold',
                state === 'done' && 'bg-success-soft text-success',
                state === 'current' && 'bg-primary text-primary-foreground',
                state === 'future' &&
                  'border-border-strong text-faint border bg-transparent'
              )}
            >
              {state === 'done' ? (
                <Check aria-hidden size={16} strokeWidth={2.4} />
              ) : (
                index + 1
              )}
            </span>
            <span className="flex flex-col">
              <span
                className={cn(
                  'text-sm font-semibold',
                  state === 'future'
                    ? 'text-muted-foreground'
                    : 'text-foreground'
                )}
              >
                {step.title}
              </span>
              <span className="text-faint text-xs max-md:hidden">
                {step.hint}
              </span>
            </span>
          </li>
        )
      })}
    </ol>
  )
}
