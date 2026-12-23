import Link from 'next/link'

import { ArrowRight, Calendar, Check, Repeat, Users } from 'lucide-react'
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
    icon: ArrowRight,
  },
  several: {
    title: 'Pay several beneficiaries',
    description: 'Same amount each, or split a total.',
    icon: Users,
  },
  scheduled: {
    title: 'Scheduled payment',
    description: 'Paid once, on the date you choose.',
    icon: Calendar,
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
    <section aria-labelledby="payment-type" className="flex flex-col gap-3.5">
      <h2 className="m-0 text-[15px] font-semibold" id="payment-type">
        Payment type
      </h2>
      <div className="flex flex-wrap gap-6">
        {GROUPS.map((group) => (
          <div
            className="flex min-w-0 flex-[1_1_380px] flex-col gap-2"
            key={group.label}
          >
            <span className="text-muted-foreground text-xs font-medium tracking-[0.08em] uppercase">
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
                      'bg-card focus-visible:ring-ring flex flex-col gap-2.5 rounded-[14px] transition-colors focus-visible:ring-2 focus-visible:outline-none',
                      selected
                        ? 'border-primary border-2 p-[15px]'
                        : 'border-border hover:border-border-strong border p-4'
                    )}
                    href={hrefFor(type)}
                    key={type}
                    scroll={false}
                  >
                    <span className="flex items-start justify-between">
                      <Icon
                        aria-hidden
                        className={
                          selected
                            ? 'text-primary-hover dark:text-info'
                            : 'text-neutral'
                        }
                        size={22}
                        strokeWidth={1.8}
                      />
                      {selected ? (
                        <span
                          aria-hidden
                          className="bg-primary text-primary-foreground flex size-[18px] items-center justify-center rounded-full"
                        >
                          <Check size={11} strokeWidth={3} />
                        </span>
                      ) : null}
                    </span>
                    <span className="flex flex-col gap-1">
                      <span className="text-sm font-semibold">
                        {card.title}
                      </span>
                      <span className="text-muted-foreground text-xs leading-[1.45]">
                        {card.description}
                      </span>
                    </span>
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
