'use client'

import { Clock, Info, Plus, Shield, X } from 'lucide-react'
import { useFieldArray } from 'react-hook-form'

import { Button } from '@/components/ui/button'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { MAX_GUARDIANS, guardianThreshold } from '@/lib/guardians'

import type { CreateFormApi } from './form'
import {
  StepHeading,
  WizardFooter,
  wizardOutlineClass,
  wizardPrimaryClass,
  wizardTextButtonClass,
} from './wizard-chrome'

const ADD_LABELS = [
  'Add a guardian',
  'Add a second guardian',
  'Add a third guardian',
]

const THRESHOLD_TOOLTIP =
  'Recovery needs approval from your guardians. With 1 guardian: 1. With 2: both. With 3: any 2.'

const SKIP_TOOLTIP =
  'Without guardians, no one can recover this treasury if your wallet is lost.'

/** Step 2: up to three guardians, all optional. Skip keeps the rows in form
 * state and goes on to Payment limits without any. */
export function GuardiansStep({
  form,
  onBack,
  onContinue,
  onSkip,
}: {
  form: CreateFormApi
  onBack: () => void
  onContinue: () => void
  onSkip: () => void
}) {
  const { append, fields, remove } = useFieldArray({
    control: form.control,
    name: 'guardians',
  })
  const rowErrors = form.formState.errors.guardians

  return (
    <section className="flex flex-col gap-6">
      <StepHeading optional title="Add guardians">
        <p className="text-neutral m-0 text-sm leading-[1.55]">
          Guardians are people or wallets you trust. They can freeze this
          treasury in an emergency and approve its recovery if your wallet is
          lost. They can never move funds.
        </p>
      </StepHeading>

      {fields.length > 0 ? (
        <div className="flex flex-col gap-3">
          {fields.map((field, index) => {
            const nameError = rowErrors?.[index]?.name
            const addressError = rowErrors?.[index]?.address
            return (
              <div
                className="border-border flex flex-wrap items-end gap-3 rounded-xl border p-3.5"
                key={field.id}
              >
                <Field
                  className="flex-[1_1_180px]"
                  data-invalid={nameError ? true : undefined}
                >
                  <FieldLabel htmlFor={`guardian-${index}-name`}>
                    Guardian {index + 1} · name
                  </FieldLabel>
                  <Input
                    aria-invalid={nameError ? true : undefined}
                    autoComplete="off"
                    id={`guardian-${index}-name`}
                    {...form.register(`guardians.${index}.name`)}
                  />
                  <FieldError>{nameError?.message}</FieldError>
                </Field>
                <Field
                  className="flex-[2_1_260px]"
                  data-invalid={addressError ? true : undefined}
                >
                  <FieldLabel htmlFor={`guardian-${index}-address`}>
                    Stellar address
                  </FieldLabel>
                  <Input
                    aria-invalid={addressError ? true : undefined}
                    autoComplete="off"
                    className="font-mono text-[13px]"
                    id={`guardian-${index}-address`}
                    spellCheck={false}
                    {...form.register(`guardians.${index}.address`)}
                  />
                  <FieldError>{addressError?.message}</FieldError>
                </Field>
                <button
                  aria-label={`Remove guardian ${index + 1}`}
                  className="border-border text-muted-foreground hover:bg-background focus-visible:ring-ring flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-lg border focus-visible:ring-2 focus-visible:outline-none"
                  onClick={() => remove(index)}
                  type="button"
                >
                  <X aria-hidden size={16} />
                </button>
              </div>
            )
          })}
        </div>
      ) : null}

      {fields.length < MAX_GUARDIANS ? (
        <button
          className="border-checkbox-border text-info hover:bg-primary-soft focus-visible:ring-ring flex h-12 w-full cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed text-sm font-medium focus-visible:ring-2 focus-visible:outline-none"
          onClick={() => append({ name: '', address: '' })}
          type="button"
        >
          <Plus aria-hidden size={15} strokeWidth={2.2} />
          {ADD_LABELS[fields.length]}
        </button>
      ) : null}

      {fields.length > 0 ? (
        <div className="flex flex-wrap gap-3 text-sm">
          <div className="bg-primary-soft text-info-strong flex flex-[1_1_260px] items-center gap-2.5 rounded-xl px-4 py-3.5">
            <Shield aria-hidden className="shrink-0" size={18} />
            <span>
              Recovery will need{' '}
              <strong>
                {guardianThreshold(fields.length)} of {fields.length}
              </strong>{' '}
              guardian{fields.length === 1 ? '' : 's'}
            </span>
            <button
              aria-label={THRESHOLD_TOOLTIP}
              className="ml-auto inline-flex shrink-0 cursor-help rounded-full opacity-80 hover:opacity-100"
              title={THRESHOLD_TOOLTIP}
              type="button"
            >
              <Info aria-hidden size={16} />
            </button>
          </div>
          <div className="bg-background text-neutral flex flex-[1_1_260px] items-center gap-2.5 rounded-xl px-4 py-3.5">
            <Clock aria-hidden className="shrink-0" size={18} />
            Guardians become active about 24 hours after creation.
          </div>
        </div>
      ) : null}

      <WizardFooter
        start={
          <button
            className={wizardTextButtonClass}
            onClick={onBack}
            type="button"
          >
            Back
          </button>
        }
      >
        <Button
          className={wizardOutlineClass}
          onClick={onSkip}
          title={SKIP_TOOLTIP}
          type="button"
          variant="outline"
        >
          Skip for now
        </Button>
        <Button
          className={wizardPrimaryClass}
          onClick={onContinue}
          type="button"
        >
          Continue
        </Button>
      </WizardFooter>
    </section>
  )
}
