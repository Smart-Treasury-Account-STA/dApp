'use client'

import Link from 'next/link'

import { Button } from '@/components/ui/button'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'

import type { CreateFormApi } from './form'
import {
  StepHeading,
  WizardFooter,
  wizardPrimaryClass,
  wizardTextButtonClass,
} from './wizard-chrome'

/** Step 1: the treasury's name. Cancel goes back to My treasuries; Continue
 * validates the name first. */
export function NameStep({
  form,
  onContinue,
}: {
  form: CreateFormApi
  onContinue: () => void
}) {
  const error = form.formState.errors.name

  return (
    <section className="flex flex-col gap-6">
      <StepHeading title="Name your treasury">
        <p className="text-muted-foreground m-0 text-sm leading-normal">
          Only visible in STA.
        </p>
      </StepHeading>

      <Field
        className="max-w-[480px] gap-2"
        data-invalid={error ? true : undefined}
      >
        <FieldLabel
          className="text-foreground text-[13px]"
          htmlFor="treasury-name"
        >
          Treasury name
        </FieldLabel>
        <Input
          aria-invalid={error ? true : undefined}
          autoComplete="off"
          autoFocus
          className="h-12 rounded-[10px] px-3.5 text-[15px] font-medium"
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

      <WizardFooter
        start={
          <Link className={wizardTextButtonClass} href="/treasuries">
            Cancel
          </Link>
        }
      >
        <Button className={wizardPrimaryClass} onClick={onContinue}>
          Continue
        </Button>
      </WizardFooter>
    </section>
  )
}
