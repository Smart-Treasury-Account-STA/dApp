import { StrKey } from '@stellar/stellar-sdk'
import { describe, expect, it } from 'vitest'

import { supportedTokens } from '@/lib/tokens'

import type { CreateDraft } from './draft'
import { draftKey } from './draft'
import {
  draftForCreate,
  effectiveForm,
  formDraft,
  guardiansContinue,
  limitsContinue,
  loadDraft,
  pageState,
  usableDraft,
  withLimit,
} from './wizard-state'

const key = (byte: number) =>
  StrKey.encodeEd25519PublicKey(Buffer.alloc(32, byte))
const OWNER = key(1)
const OTHER = key(2)
const GUARDIAN = key(3)

const TOKENS = supportedTokens().map((token) => token.contractId)
const [USDC, XLM] = TOKENS
const LIMITS = [{ asset: USDC, maxSingleTransfer: '5000000000' }]

const form = {
  name: 'Ops',
  guardians: [{ name: 'Ann', address: GUARDIAN }],
  limits: LIMITS,
}
const KEEP = { guardians: false, limits: false }

const draft: CreateDraft = { v: 1, owner: OWNER, network: 'testnet', form }

const base = {
  canSignIn: true,
  connected: true,
  deployNotConfigured: false,
  draft: null,
  restoring: false,
  sessionAvailable: true,
  sessionError: false,
}

describe('effectiveForm', () => {
  it('drops the guardians when skipped and keeps the rows otherwise', () => {
    expect(effectiveForm(form, { ...KEEP, guardians: true })).toEqual({
      name: 'Ops',
      guardians: [],
      limits: LIMITS,
    })
    expect(effectiveForm(form, KEEP)).toEqual(form)
  })

  it('drops the limits when skipped, and only them', () => {
    expect(effectiveForm(form, { ...KEEP, limits: true })).toEqual({
      ...form,
      limits: [],
    })
  })

  it('reads field values without limits as no limits', () => {
    expect(effectiveForm({ name: 'Ops', guardians: [] }, KEEP)).toEqual({
      name: 'Ops',
      guardians: [],
      limits: [],
    })
  })
})

describe('withLimit', () => {
  const usdc = { asset: USDC, maxSingleTransfer: '10' }
  const xlm = { asset: XLM, maxSingleTransfer: '20' }

  it('adds a token in the order the tokens are listed', () => {
    expect(withLimit([xlm], USDC, '10', TOKENS)).toEqual([usdc, xlm])
    expect(withLimit(undefined, XLM, '20', TOKENS)).toEqual([xlm])
  })

  it('replaces the limit of a token that has one', () => {
    expect(withLimit([usdc, xlm], USDC, '30', TOKENS)).toEqual([
      { asset: USDC, maxSingleTransfer: '30' },
      xlm,
    ])
  })

  it('removes the token when the field holds no amount', () => {
    expect(withLimit([usdc, xlm], USDC, '', TOKENS)).toEqual([xlm])
    expect(withLimit([xlm], USDC, '', TOKENS)).toEqual([xlm])
  })
})

describe('formDraft', () => {
  const args = {
    existing: null,
    network: 'testnet',
    owner: OWNER,
    skipGuardians: false,
    skipLimits: false,
    values: form,
  }

  it('writes the effective form', () => {
    expect(formDraft(args)?.form.guardians).toHaveLength(1)
    expect(formDraft({ ...args, skipGuardians: true })?.form.guardians).toEqual(
      []
    )
    expect(formDraft(args)?.form.limits).toEqual(LIMITS)
    expect(formDraft({ ...args, skipLimits: true })?.form.limits).toEqual([])
  })

  it('writes nothing while a limit does not parse, unless limits are skipped', () => {
    const values = {
      ...form,
      limits: [{ asset: USDC, maxSingleTransfer: '0' }],
    }
    expect(formDraft({ ...args, values })).toBeNull()
    expect(formDraft({ ...args, skipLimits: true, values })).not.toBeNull()
  })

  it('never overwrites a draft that holds a deploy', () => {
    const deploy = { txHash: 'h', submittedAt: 1 }
    expect(formDraft({ ...args, existing: { ...draft, deploy } })).toBeNull()
  })

  it('writes nothing while the form does not parse', () => {
    expect(
      formDraft({ ...args, values: { name: '', guardians: [] } })
    ).toBeNull()
    expect(
      formDraft({
        ...args,
        values: { name: 'Ops', guardians: [{ name: 'A', address: 'nope' }] },
      })
    ).toBeNull()
    // Invalid rows do not matter when they are skipped.
    expect(
      formDraft({
        ...args,
        skipGuardians: true,
        values: { name: 'Ops', guardians: [{ name: 'A', address: 'nope' }] },
      })
    ).not.toBeNull()
  })
})

describe('a draft whose form no longer parses but holds a hash', () => {
  const invalid: CreateDraft = {
    ...draft,
    form: { name: '', guardians: [], limits: [] },
    deploy: { txHash: 'h', submittedAt: 1 },
    formInvalid: true,
  }

  it('is never overwritten by the wizard and is resumed, not rewritten', () => {
    expect(
      formDraft({
        existing: invalid,
        network: 'testnet',
        owner: OWNER,
        skipGuardians: false,
        skipLimits: false,
        values: form,
      })
    ).toBeNull()
    expect(draftForCreate(invalid, form, OWNER, 'testnet')).toEqual({
      kind: 'resume',
      draft: invalid,
    })
    expect(usableDraft(invalid, OWNER, 'testnet')).toBe(invalid)
    expect(pageState({ ...base, draft: invalid })).toEqual({
      kind: 'resume',
      draft: invalid,
    })
  })
})

describe('usableDraft and loadDraft', () => {
  it('requires the same owner and network', () => {
    expect(usableDraft(draft, OWNER, 'testnet')).toBe(draft)
    expect(usableDraft(draft, OTHER, 'testnet')).toBeNull()
    expect(usableDraft(draft, OWNER, 'mainnet')).toBeNull()
    expect(usableDraft(null, OWNER, 'testnet')).toBeNull()
  })

  it('reads through storage and tolerates none', () => {
    const storageKey = draftKey('testnet', OWNER)
    const storage = { getItem: () => JSON.stringify(draft) }
    expect(loadDraft(storage, storageKey, OWNER, 'testnet')).toEqual(draft)
    expect(loadDraft(storage, storageKey, OTHER, 'testnet')).toBeNull()
    expect(loadDraft(null, storageKey, OWNER, 'testnet')).toBeNull()
  })
})

describe('pageState', () => {
  it('waits while a wallet is being restored, rather than asking to connect', () => {
    expect(pageState({ ...base, restoring: true, connected: false })).toEqual({
      kind: 'loading',
    })
  })

  it('follows the order of the spec', () => {
    expect(pageState({ ...base, connected: false })).toEqual({
      kind: 'connect',
    })
    expect(
      pageState({ ...base, canSignIn: false, deployNotConfigured: true })
    ).toEqual({ kind: 'refuse' })
    expect(pageState({ ...base, deployNotConfigured: true, draft })).toEqual({
      kind: 'unconfigured',
      deploy: true,
      signIn: false,
    })
    expect(pageState({ ...base, sessionAvailable: false })).toEqual({
      kind: 'unconfigured',
      deploy: false,
      signIn: true,
    })
    expect(pageState({ ...base, sessionAvailable: undefined })).toEqual({
      kind: 'loading',
    })
  })

  it('resumes a draft that holds a deploy, prefills a form-only one', () => {
    const deployed = { ...draft, deploy: { txHash: 'h', submittedAt: 1 } }
    expect(pageState({ ...base, draft: deployed })).toEqual({
      kind: 'resume',
      draft: deployed,
    })
    expect(pageState({ ...base, draft })).toEqual({
      kind: 'wizard',
      initialForm: form,
    })
    expect(pageState(base)).toEqual({ kind: 'wizard' })
  })
})

describe('pageState with a failing or unavailable sign-in probe', () => {
  const deployed = { ...draft, deploy: { txHash: 'h', submittedAt: 1 } }

  it('resumes a draft that holds a deploy before it reports unconfigured', () => {
    expect(
      pageState({ ...base, draft: deployed, sessionAvailable: false })
    ).toEqual({ kind: 'resume', draft: deployed })
    expect(
      pageState({
        ...base,
        draft: deployed,
        sessionAvailable: undefined,
        sessionError: true,
      })
    ).toEqual({ kind: 'resume', draft: deployed })
  })

  it('still reports unconfigured when the draft has no deploy', () => {
    expect(pageState({ ...base, draft, sessionAvailable: false })).toEqual({
      kind: 'unconfigured',
      deploy: false,
      signIn: true,
    })
  })

  it('shows a probe error with no data as its own state, never as not configured', () => {
    expect(
      pageState({ ...base, sessionAvailable: undefined, sessionError: true })
    ).toEqual({ kind: 'session-error' })
  })
})

describe('guardiansContinue', () => {
  it('treats no rows as Skip', () => {
    expect(guardiansContinue(0)).toBe('skip')
    expect(guardiansContinue(2)).toBe('validate')
  })
})

describe('limitsContinue', () => {
  it('skips with no limit set and validates any that is', () => {
    expect(limitsContinue(0)).toBe('skip')
    expect(limitsContinue(1)).toBe('validate')
  })
})

describe('draftForCreate', () => {
  it('resumes a stored draft that holds a deploy or a deployed result', () => {
    const deploy = { ...draft, deploy: { txHash: 'h', submittedAt: 1 } }
    expect(draftForCreate(deploy, form, OWNER, 'testnet')).toEqual({
      kind: 'resume',
      draft: deploy,
    })
    const deployed = {
      ...draft,
      deployed: {
        txHash: 'h',
        smartAccountId: 'a',
        policyEngineId: 'b',
        intentRegistryId: 'c',
        recoveryManagerId: 'd',
        transferAdapterId: 'e',
        splitAdapterId: 'f',
      },
    } as CreateDraft
    expect(draftForCreate(deployed, form, OWNER, 'testnet').kind).toBe('resume')
  })

  it('writes when nothing or only a form is stored', () => {
    const expected = { kind: 'write', draft }
    expect(draftForCreate(null, form, OWNER, 'testnet')).toEqual(expected)
    expect(draftForCreate(draft, form, OWNER, 'testnet')).toEqual(expected)
  })
})
