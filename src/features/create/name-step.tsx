'use client'

import Link from 'next/link'

import type { UseFormReturn } from 'react-hook-form'

import { Button } from '@/components/ui/button'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'

import type { CreateTreasuryForm } from './form'

/** Step 1: the treasury's name. Cancel goes back to My treasuries; Continue
 * validates the name first. */
export function NameStep({
  form,
  onContinue,
}: {
  form: UseFormReturn<CreateTreasuryForm>
  onContinue: () => void
}) {
  const error = form.formState.errors.name

  return (
    <section className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <h2 className="m-0 text-xl font-semibold">Name your treasury</h2>
        <p className="text-muted-foreground m-0 text-sm">
          Only visible in STA.
        </p>
      </div>

      <Field data-invalid={error ? true : undefined}>
        <FieldLabel htmlFor="treasury-name">Treasury name</FieldLabel>
        <Input
          aria-invalid={error ? true : undefined}
          autoComplete="off"
          autoFocus
          id="treasury-name"
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              onContinue()
            }
          }}
          {...form.register('name')}
        />
        <FieldError>{error?.message}</FieldError>
      </Field>

      <div className="flex justify-end gap-3">
        <Button asChild variant="secondary">
          <Link href="/treasuries">Cancel</Link>
        </Button>
        <Button onClick={onContinue}>Continue</Button>
      </div>
    </section>
  )
}
