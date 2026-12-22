import { type CreateDraft, readDraft } from './draft'
import {
  type CreateTreasuryForm,
  type CreateTreasuryFormInput,
  createTreasurySchema,
} from './form'

/**
 * Pure decisions of the create-treasury wizard, kept out of the components so
 * they can be tested without a DOM.
 */

/** Which optional steps were left with "Skip for now". */
export type Skipped = { guardians: boolean; limits: boolean }

/**
 * The form the treasury is created from. Skipping guardians or limits keeps
 * what was typed in form state (so Back restores it) but creates with none.
 * `values` are the fields as they stand, where `limits` may be absent.
 */
export function effectiveForm(
  values: CreateTreasuryFormInput,
  skip: Skipped
): CreateTreasuryForm {
  return {
    ...values,
    guardians: skip.guardians ? [] : values.guardians,
    limits: skip.limits ? [] : (values.limits ?? []),
  }
}

type Limit = CreateTreasuryForm['limits'][number]

/**
 * `limits` after one token's amount field changed. `units` is what the field
 * holds in base units, or '' when it holds no amount: the token then has no
 * limit and leaves the list. Rows keep the order of `tokenOrder`, so the
 * list reads the same whatever order the fields were filled in.
 */
export function withLimit(
  limits: readonly Limit[] | undefined,
  asset: string,
  units: string,
  tokenOrder: readonly string[]
): Limit[] {
  const next = (limits ?? []).filter((limit) => limit.asset !== asset)
  if (units !== '') next.push({ asset, maxSingleTransfer: units })
  const place = (limit: Limit) => {
    const index = tokenOrder.indexOf(limit.asset)
    return index === -1 ? tokenOrder.length : index
  }
  return next.sort((a, b) => place(a) - place(b))
}

/**
 * The draft to store on a step change, or null when there is nothing to store
 * yet or the stored one must not be touched. A draft that already holds a
 * deploy is the runner's, and the wizard never overwrites it. Rows that do
 * not parse yet would make `readDraft` drop the whole draft, so they are not
 * written.
 */
export function formDraft({
  existing,
  network,
  owner,
  skipGuardians,
  skipLimits,
  values,
}: {
  existing: CreateDraft | null
  network: string
  owner: string
  skipGuardians: boolean
  skipLimits: boolean
  values: CreateTreasuryFormInput
}): CreateDraft | null {
  if (existing?.deploy || existing?.deployed) return null
  const parsed = createTreasurySchema.safeParse(
    effectiveForm(values, { guardians: skipGuardians, limits: skipLimits })
  )
  if (!parsed.success) return null
  return { v: 1, owner, network, form: parsed.data }
}

/** A stored draft is used only for the wallet and network that wrote it. */
export function usableDraft(
  draft: CreateDraft | null,
  owner: string,
  network: string
): CreateDraft | null {
  return draft && draft.owner === owner && draft.network === network
    ? draft
    : null
}

/** Reads the draft for this wallet and network, or null (also without storage). */
export function loadDraft(
  storage: Pick<Storage, 'getItem'> | null,
  key: string,
  owner: string,
  network: string
): CreateDraft | null {
  return storage ? usableDraft(readDraft(storage, key), owner, network) : null
}

export type PageState =
  | { kind: 'connect' }
  | { kind: 'refuse' }
  | { kind: 'unconfigured'; deploy: boolean; signIn: boolean }
  | { kind: 'loading' }
  | { kind: 'session-error' }
  | { kind: 'resume'; draft: CreateDraft }
  | { kind: 'wizard'; initialForm?: CreateTreasuryForm }

/** Which screen `/treasuries/new` shows, in the order the spec lists them. */
export function pageState({
  canSignIn,
  connected,
  deployNotConfigured,
  draft,
  restoring,
  sessionAvailable,
  sessionError,
}: {
  canSignIn: boolean
  connected: boolean
  deployNotConfigured: boolean
  draft: CreateDraft | null
  /** The wallet of the last visit is being reconnected after a reload. */
  restoring: boolean
  /** Undefined while the probe is still running. */
  sessionAvailable: boolean | undefined
  /** The probe failed and there is no earlier answer to fall back on. */
  sessionError: boolean
}): PageState {
  if (restoring) return { kind: 'loading' }
  if (!connected) return { kind: 'connect' }
  if (!canSignIn) return { kind: 'refuse' }
  if (deployNotConfigured) {
    return {
      kind: 'unconfigured',
      deploy: true,
      signIn: sessionAvailable === false,
    }
  }
  // A draft that holds a deploy is resumed whatever the sign-in probe says:
  // the runner needs the hash, and a flaky probe must never unmount it.
  if (draft?.deploy || draft?.deployed) return { kind: 'resume', draft }
  if (sessionError && sessionAvailable === undefined) {
    return { kind: 'session-error' }
  }
  if (sessionAvailable === false) {
    return { kind: 'unconfigured', deploy: false, signIn: true }
  }
  if (sessionAvailable === undefined) return { kind: 'loading' }
  return draft
    ? { kind: 'wizard', initialForm: draft.form }
    : { kind: 'wizard' }
}

/** Continue on Guardians: no rows behaves like Skip, rows get validated. */
export function guardiansContinue(rowCount: number): 'skip' | 'validate' {
  return rowCount === 0 ? 'skip' : 'validate'
}

/** Continue on Payment limits: no limit behaves like Skip, any gets validated. */
export function limitsContinue(limitCount: number): 'skip' | 'validate' {
  return limitCount === 0 ? 'skip' : 'validate'
}

/**
 * What entering the runner does. Another tab may have started a deploy for the
 * same wallet and network since this page loaded, and its draft holds the
 * transaction hash, so a stored deploy is resumed, never overwritten.
 */
export function draftForCreate(
  stored: CreateDraft | null,
  form: CreateTreasuryForm,
  owner: string,
  network: string
):
  | { kind: 'write'; draft: CreateDraft }
  | { kind: 'resume'; draft: CreateDraft } {
  if (stored?.deploy || stored?.deployed)
    return { kind: 'resume', draft: stored }
  return { kind: 'write', draft: { v: 1, owner, network, form } }
}
