'use client'

import { Info, Plus, Trash2 } from 'lucide-react'
import { type UseFormReturn, useFieldArray } from 'react-hook-form'

import { Button } from '@/components/ui/button'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { MAX_GUARDIANS, guardianThreshold } from '@/lib/guardians'

import type { CreateTreasuryForm } from './form'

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
 * state and goes on to Review without any. */
export function GuardiansStep({
  form,
  onBack,
  onContinue,
  onSkip,
}: {
  form: UseFormReturn<CreateTreasuryForm>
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
      <div className="flex flex-col gap-2">
        <h2 className="m-0 flex items-center gap-2 text-xl font-semibold">
          Guardians
          <span className="text-muted-foreground text-sm font-normal">
            Optional
          </span>
        </h2>
        <p className="text-muted-foreground m-0 text-sm leading-relaxed">
          Guardians are people or wallets you trust. They can freeze this
          treasury in an emergency and approve its recovery if your wallet is
          lost. They can never move funds.
        </p>
      </div>

      {fields.map((field, index) => {
        const nameError = rowErrors?.[index]?.name
        const addressError = rowErrors?.[index]?.address
        return (
          <div
            className="border-border flex flex-col gap-4 rounded-xl border p-4"
            key={field.id}
          >
            <div className="flex items-center justify-between gap-3">
              <span className="text-sm font-semibold">
                Guardian {index + 1}
              </span>
              <Button
                aria-label={`Remove guardian ${index + 1}`}
                onClick={() => remove(index)}
                size="sm"
                type="button"
                variant="ghost"
              >
                <Trash2 aria-hidden size={15} />
              </Button>
            </div>
            <Field data-invalid={nameError ? true : undefined}>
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
            <Field data-invalid={addressError ? true : undefined}>
              <FieldLabel htmlFor={`guardian-${index}-address`}>
                Stellar address
              </FieldLabel>
              <Input
                aria-invalid={addressError ? true : undefined}
                autoComplete="off"
                className="font-mono"
                id={`guardian-${index}-address`}
                spellCheck={false}
                {...form.register(`guardians.${index}.address`)}
              />
              <FieldError>{addressError?.message}</FieldError>
            </Field>
          </div>
        )
      })}

      {fields.length < MAX_GUARDIANS ? (
        <div>
          <Button
            onClick={() => append({ name: '', address: '' })}
            type="button"
            variant="secondary"
          >
            <Plus aria-hidden size={16} />
            {ADD_LABELS[fields.length]}
          </Button>
        </div>
      ) : null}

      {fields.length > 0 ? (
        <div className="bg-card-subtle flex flex-col gap-1.5 rounded-xl p-4 text-sm">
          <span className="flex items-center gap-2">
            <span>
              Recovery will need{' '}
              <strong>
                {guardianThreshold(fields.length)} of {fields.length}
              </strong>{' '}
              guardian{fields.length === 1 ? '' : 's'}
            </span>
            <span
              className="text-faint inline-flex"
              role="img"
              aria-label={THRESHOLD_TOOLTIP}
              title={THRESHOLD_TOOLTIP}
            >
              <Info aria-hidden size={15} />
            </span>
          </span>
          <span className="text-muted-foreground">
            Guardians become active about 24 hours after creation.
          </span>
        </div>
      ) : null}

      <div className="flex flex-wrap justify-between gap-3">
        <Button onClick={onBack} type="button" variant="secondary">
          Back
        </Button>
        <div className="flex gap-3">
          <Button
            onClick={onSkip}
            title={SKIP_TOOLTIP}
            type="button"
            variant="ghost"
          >
            Skip for now
          </Button>
          <Button onClick={onContinue} type="button">
            Continue
          </Button>
        </div>
      </div>
    </section>
  )
}
