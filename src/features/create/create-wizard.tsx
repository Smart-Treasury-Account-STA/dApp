'use client'

import { useMemo, useState } from 'react'

import { zodResolver } from '@hookform/resolvers/zod'
import { useForm } from 'react-hook-form'

import { PageHeading } from '@/components/shell/page-heading'
import { Button } from '@/components/ui/button'
import { NETWORK } from '@/config'
import { useWallet } from '@/providers/wallet-provider'

import { CreateRunner } from './create-runner'
import { type CreateDraft, draftKey, readDraft, writeDraft } from './draft'
import {
  type CreateTreasuryForm,
  type CreateTreasuryFormInput,
  STEP_FIELDS,
  makeCreateTreasurySchema,
} from './form'
import { GuardiansStep } from './guardians-step'
import { LimitsStep } from './limits-step'
import { NameStep } from './name-step'
import { ReviewStep } from './review-step'
import { Stepper, type WizardStep } from './stepper'
import {
  type Skipped,
  draftForCreate,
  effectiveForm,
  formDraft,
  guardiansContinue,
  limitsContinue,
} from './wizard-state'

const EMPTY_FORM: CreateTreasuryForm = { name: '', guardians: [], limits: [] }

/**
 * The create-treasury wizard: Name, Guardians, Payment limits, Review, then
 * the approval runner. It owns the form and the step; every step change
 * stores the form as a local draft. Entering the runner stores the effective
 * form (no guardians or no limits when skipped), and from then on the draft
 * is the runner's source.
 *
 * Rendered only with a connected wallet, and keyed by its address so a
 * wallet switch starts over.
 */
export function CreateWizard({
  initialForm,
}: {
  initialForm?: CreateTreasuryForm
}) {
  const { wallet } = useWallet()
  const owner = wallet.address as string
  const key = draftKey(NETWORK.id, owner)

  const [step, setStep] = useState<WizardStep>('name')
  const [skipped, setSkipped] = useState<Skipped>({
    guardians: false,
    limits: false,
  })
  const [runnerDraft, setRunnerDraft] = useState<CreateDraft | null>(null)
  const [createError, setCreateError] = useState<string | null>(null)
  const schema = useMemo(() => makeCreateTreasurySchema(owner), [owner])

  const form = useForm<CreateTreasuryFormInput, unknown, CreateTreasuryForm>({
    resolver: zodResolver(schema),
    mode: 'onTouched',
    defaultValues: initialForm ?? EMPTY_FORM,
  })

  function persist(skip: Skipped) {
    const draft = formDraft({
      existing: readDraft(window.localStorage, key),
      network: NETWORK.id,
      owner,
      skipGuardians: skip.guardians,
      skipLimits: skip.limits,
      values: form.getValues(),
    })
    if (draft) writeDraft(window.localStorage, key, draft)
  }

  function goTo(next: WizardStep, skip: Skipped = skipped) {
    persist(skip)
    setSkipped(skip)
    setCreateError(null)
    setStep(next)
  }

  async function continueName() {
    if (await form.trigger(STEP_FIELDS.name)) goTo('guardians')
  }

  function leaveGuardians(skip: boolean) {
    goTo('limits', { ...skipped, guardians: skip })
  }

  async function continueGuardians() {
    if (guardiansContinue(form.getValues('guardians').length) === 'skip') {
      leaveGuardians(true)
      return
    }
    if (!(await form.trigger(STEP_FIELDS.guardians))) return
    leaveGuardians(false)
  }

  function leaveLimits(skip: boolean) {
    goTo('review', { ...skipped, limits: skip })
  }

  async function continueLimits() {
    const count = (form.getValues('limits') ?? []).length
    if (limitsContinue(count) === 'skip') {
      leaveLimits(true)
      return
    }
    if (!(await form.trigger(STEP_FIELDS.limits))) return
    leaveLimits(false)
  }

  function create() {
    const effective = effectiveForm(form.getValues(), skipped)
    const parsed = schema.safeParse(effective)
    if (!parsed.success) {
      setCreateError(
        parsed.error.issues[0]?.message ?? 'Check the details and try again.'
      )
      return
    }
    const decision = draftForCreate(
      readDraft(window.localStorage, key),
      parsed.data,
      owner,
      NETWORK.id
    )
    if (decision.kind === 'write') {
      writeDraft(window.localStorage, key, decision.draft)
    }
    setRunnerDraft(decision.draft)
    setStep('create')
  }

  // Review shows exactly what is stored and signed: the parsed values.
  const reviewParse =
    step === 'review'
      ? schema.safeParse(effectiveForm(form.getValues(), skipped))
      : null

  // `--title-line` is the height of the page title's line. The card starts
  // under that line, as it did when the title sat above the whole grid.
  return (
    <div className="grid grid-cols-[220px_1fr] items-start gap-10 [--title-line:45px] max-md:grid-cols-1 max-md:gap-6">
      {/* The title and the steps stay in view while the card scrolls. */}
      <div className="flex flex-col gap-7 md:sticky md:top-6">
        <div className="whitespace-nowrap md:h-(--title-line)">
          <PageHeading>Create treasury</PageHeading>
        </div>
        <Stepper current={step} />
      </div>
      <div className="border-border bg-card rounded-2xl border p-8 max-sm:p-5 md:mt-[calc(var(--title-line)+1.75rem)]">
        {step === 'name' ? (
          <NameStep form={form} onContinue={() => void continueName()} />
        ) : step === 'guardians' ? (
          <GuardiansStep
            form={form}
            onBack={() => goTo('name')}
            onContinue={() => void continueGuardians()}
            onSkip={() => leaveGuardians(true)}
          />
        ) : step === 'limits' ? (
          <LimitsStep
            form={form}
            onBack={() => goTo('guardians')}
            onContinue={() => void continueLimits()}
            onSkip={() => leaveLimits(true)}
          />
        ) : step === 'review' ? (
          reviewParse?.success ? (
            <ReviewStep
              createError={createError}
              form={reviewParse.data}
              onBack={() => goTo('limits')}
              onCreate={create}
              owner={owner}
            />
          ) : (
            <section className="flex flex-col gap-4">
              <p className="text-danger m-0 text-sm" role="alert">
                {reviewParse?.error.issues[0]?.message ??
                  'Check the details and try again.'}
              </p>
              <div>
                <Button onClick={() => goTo('name')} variant="secondary">
                  Back to the start
                </Button>
              </div>
            </section>
          )
        ) : runnerDraft ? (
          <CreateRunner draft={runnerDraft} />
        ) : null}
      </div>
    </div>
  )
}
