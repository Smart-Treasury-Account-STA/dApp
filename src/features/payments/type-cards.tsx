import Link from 'next/link'

import { CalendarClock, Check, Repeat, Send, Users } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'

import type { PaymentType } from '@/features/payments/payment-route'
import { cn } from '@/lib/utils'

const CARDS: Record<
  PaymentType,
  { title: string; description: string; icon: LucideIcon }
> = {
  single: {
    title: 'Single payment',
    description: 'One amount to one beneficiary.',
    icon: Send,
  },
  several: {
    title: 'Pay several beneficiaries',
    description: 'Same amount each, or split a total.',
    icon: Users,
  },
  scheduled: {
    title: 'Scheduled payment',
    description: 'Paid once, on the date you choose.',
    icon: CalendarClock,
  },
  recurring: {
    title: 'Recurring payment',
    description: 'Weekly or monthly, between two dates.',
    icon: Repeat,
  },
}

const GROUPS: readonly { label: string; types: readonly PaymentType[] }[] = [
  { label: 'Pay now', types: ['single', 'several'] },
  { label: 'Pay later', types: ['scheduled', 'recurring'] },
]

/**
 * "Payment type", as `NewPayment.dc.html`: four cards in two groups, each a
 * link to its own URL. The current one has a primary border, a primary
 * icon and a check.
 */
export function PaymentTypeCards({
  current,
  hrefFor,
}: {
  current: PaymentType
  hrefFor: (type: PaymentType) => string
}) {
  return (
    <section aria-labelledby="payment-type" className="flex flex-col gap-3">
      <h2 className="m-0 text-base font-semibold" id="payment-type">
        Payment type
      </h2>
      <div className="grid gap-5 xl:grid-cols-2">
        {GROUPS.map((group) => (
          <div className="flex flex-col gap-2" key={group.label}>
            <span className="text-muted-foreground text-[11px] font-semibold tracking-[0.08em] uppercase">
              {group.label}
            </span>
            <div className="grid flex-1 gap-3 sm:grid-cols-2">
              {group.types.map((type) => {
                const card = CARDS[type]
                const Icon = card.icon
                const selected = type === current
                return (
                  <Link
                    aria-current={selected ? 'true' : undefined}
                    className={cn(
                      'bg-card focus-visible:ring-ring relative flex flex-col gap-3 rounded-xl border p-4 transition-colors focus-visible:ring-2 focus-visible:outline-none',
                      selected
                        ? 'border-primary ring-primary ring-1'
                        : 'border-border hover:border-border-strong'
                    )}
                    href={hrefFor(type)}
                    key={type}
                    scroll={false}
                  >
                    <span
                      className={cn(
                        'flex size-9 items-center justify-center rounded-lg',
                        selected
                          ? 'bg-primary-soft text-primary dark:text-info'
                          : 'bg-muted text-muted-foreground'
                      )}
                    >
                      <Icon aria-hidden size={18} strokeWidth={1.8} />
                    </span>
                    <span className="flex flex-col gap-1 pr-6">
                      <span className="text-sm font-semibold">
                        {card.title}
                      </span>
                      <span className="text-muted-foreground text-[13px] leading-normal">
                        {card.description}
                      </span>
                    </span>
                    {selected ? (
                      <span
                        aria-hidden
                        className="bg-primary text-primary-foreground absolute top-3 right-3 flex size-5 items-center justify-center rounded-full"
                      >
                        <Check size={12} strokeWidth={3} />
                      </span>
                    ) : null}
                  </Link>
                )
              })}
            </div>
          </div>
        ))}
      </div>
    </section>
  )
}
