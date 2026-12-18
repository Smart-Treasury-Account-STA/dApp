import type { DeployedAccountResult } from '@/lib/deployAccount'

import { type CreateTreasuryForm, createTreasurySchema } from './form'

/**
 * Local draft of the create-treasury wizard, kept in localStorage so a reload
 * in the middle of the run resumes instead of starting over. It is the only
 * thing that remembers the deploy transaction hash, and that hash is what
 * stops a reload from deploying a second treasury. Pure over a storage
 * handle: no clock, no globals.
 */

export type CreateDraft = {
  v: 1
  owner: string
  network: string
  form: CreateTreasuryForm
  /** Set before the deploy is submitted; re-check it, never deploy again. */
  deploy?: { txHash: string; submittedAt: number }
  /** Set once the deploy is confirmed on chain. */
  deployed?: DeployedAccountResult & { txHash: string }
  /**
   * Set when the stored form no longer parses but the draft holds a deploy
   * hash. `form` is then an empty placeholder: the draft is kept only so the
   * hash is never lost, and nothing may run or write it back from it.
   */
  formInvalid?: true
}

export function draftKey(network: string, owner: string): string {
  return 'sta:create-draft:' + network + ':' + owner
}

const CONTRACT_IDS = [
  'smartAccountId',
  'policyEngineId',
  'intentRegistryId',
  'recoveryManagerId',
  'transferAdapterId',
  'splitAdapterId',
] as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isDeploy(value: unknown): value is NonNullable<CreateDraft['deploy']> {
  return (
    isRecord(value) &&
    typeof value.txHash === 'string' &&
    typeof value.submittedAt === 'number' &&
    Number.isFinite(value.submittedAt)
  )
}

function isDeployed(
  value: unknown
): value is NonNullable<CreateDraft['deployed']> {
  return (
    isRecord(value) &&
    typeof value.txHash === 'string' &&
    CONTRACT_IDS.every((k) => typeof value[k] === 'string')
  )
}

/** The stored draft, or null when absent, corrupt, or no longer valid. */
export function readDraft(
  storage: Pick<Storage, 'getItem'>,
  key: string
): CreateDraft | null {
  try {
    const raw = storage.getItem(key)
    if (raw === null) return null
    const data: unknown = JSON.parse(raw)
    if (!isRecord(data) || data.v !== 1) return null
    if (typeof data.owner !== 'string' || typeof data.network !== 'string') {
      return null
    }
    if (data.deploy !== undefined && !isDeploy(data.deploy)) return null
    if (data.deployed !== undefined && !isDeployed(data.deployed)) return null
    const form = createTreasurySchema.safeParse(data.form)
    // A form that no longer parses must not take a deploy hash with it.
    if (
      !form.success &&
      data.deploy === undefined &&
      data.deployed === undefined
    ) {
      return null
    }
    const draft: CreateDraft = {
      v: 1,
      owner: data.owner,
      network: data.network,
      form: form.success ? form.data : { name: '', guardians: [], limits: [] },
    }
    if (!form.success) draft.formInvalid = true
    if (data.deploy !== undefined) draft.deploy = data.deploy
    if (data.deployed !== undefined) draft.deployed = data.deployed
    return draft
  } catch {
    return null
  }
}

/**
 * `draft` with the deploy and deployed result of what is stored now, when the
 * stored draft is for the same wallet and network. Another tab (or an earlier
 * write) may know a hash this copy does not; storage wins for those two fields.
 */
export function mergeStoredDeploy(
  draft: CreateDraft,
  stored: CreateDraft | null
): CreateDraft {
  if (
    !stored ||
    stored.owner !== draft.owner ||
    stored.network !== draft.network
  ) {
    return draft
  }
  const merged: CreateDraft = { ...draft }
  if (stored.deploy) merged.deploy = stored.deploy
  if (stored.deployed) merged.deployed = stored.deployed
  return merged
}

export function writeDraft(
  storage: Pick<Storage, 'setItem'>,
  key: string,
  draft: CreateDraft
): void {
  storage.setItem(key, JSON.stringify(draft))
}

export function clearDraft(
  storage: Pick<Storage, 'removeItem'>,
  key: string
): void {
  storage.removeItem(key)
}
