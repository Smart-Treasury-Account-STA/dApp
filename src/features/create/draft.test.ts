import { Keypair } from '@stellar/stellar-sdk'
import { describe, expect, it } from 'vitest'

import {
  type CreateDraft,
  clearDraft,
  draftKey,
  mergeStoredDeploy,
  readDraft,
  writeDraft,
} from './draft'

const G1 = Keypair.random().publicKey()

function memory() {
  const map = new Map<string, string>()
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  }
}

const ids = {
  smartAccountId: 'C1',
  policyEngineId: 'C2',
  intentRegistryId: 'C3',
  recoveryManagerId: 'C4',
  transferAdapterId: 'C5',
  splitAdapterId: 'C6',
}

const base: CreateDraft = {
  v: 1,
  owner: 'GOWNER',
  network: 'testnet',
  form: {
    name: 'Ops',
    guardians: [{ name: 'Ann', address: G1 }],
    limits: [],
  },
}

function readRaw(value: unknown) {
  const s = memory()
  s.setItem('k', typeof value === 'string' ? value : JSON.stringify(value))
  return readDraft(s, 'k')
}

describe('draftKey', () => {
  it('differs per address and network', () => {
    expect(draftKey('testnet', 'GA')).toBe('sta:create-draft:testnet:GA')
    expect(draftKey('testnet', 'GA')).not.toBe(draftKey('testnet', 'GB'))
    expect(draftKey('testnet', 'GA')).not.toBe(draftKey('mainnet', 'GA'))
  })
})

describe('readDraft', () => {
  it('returns null when nothing is stored', () => {
    expect(readDraft(memory(), 'k')).toBeNull()
  })

  it('returns null for corrupt JSON and wrong version', () => {
    expect(readRaw('{not json')).toBeNull()
    expect(readRaw({ ...base, v: 2 })).toBeNull()
  })

  it('returns null when the form fails the schema', () => {
    expect(readRaw({ ...base, form: { name: '', guardians: [] } })).toBeNull()
  })

  it('returns null for a missing or non-string owner or network', () => {
    expect(readRaw({ ...base, owner: undefined })).toBeNull()
    expect(readRaw({ ...base, owner: 5 })).toBeNull()
    expect(readRaw({ ...base, network: undefined })).toBeNull()
    expect(readRaw({ ...base, network: null })).toBeNull()
  })

  it('returns null for a malformed deploy or deployed', () => {
    expect(
      readRaw({ ...base, deploy: { txHash: 1, submittedAt: 1 } })
    ).toBeNull()
    expect(
      readRaw({ ...base, deploy: { txHash: 'h', submittedAt: 'x' } })
    ).toBeNull()
    expect(readRaw({ ...base, deploy: { txHash: 'h' } })).toBeNull()
    expect(
      readRaw({ ...base, deployed: { txHash: 'h', smartAccountId: 'C1' } })
    ).toBeNull()
    expect(readRaw({ ...base, deployed: { ...ids } })).toBeNull()
  })

  it('never throws when storage throws', () => {
    const bad = {
      getItem: () => {
        throw new Error('denied')
      },
    }
    expect(readDraft(bad, 'k')).toBeNull()
  })
})

describe('writeDraft / clearDraft', () => {
  it('round trips a draft with deploy and deployed', () => {
    const s = memory()
    const draft: CreateDraft = {
      ...base,
      deploy: { txHash: 'h', submittedAt: 1700 },
      deployed: { ...ids, txHash: 'h' },
    }
    writeDraft(s, 'k', draft)
    expect(readDraft(s, 'k')).toEqual(draft)
  })

  it('clearDraft removes it', () => {
    const s = memory()
    writeDraft(s, 'k', base)
    clearDraft(s, 'k')
    expect(readDraft(s, 'k')).toBeNull()
  })
})

describe('a stored form that no longer parses', () => {
  const deploy = { txHash: 'h1', submittedAt: 5 }
  const badForm = { name: '', guardians: [] }

  it('still returns the draft when it holds a deploy hash, marked invalid', () => {
    const draft = readRaw({ ...base, form: badForm, deploy })
    expect(draft).toMatchObject({ owner: 'GOWNER', deploy, formInvalid: true })
  })

  it('still returns the draft when it holds a deployed result', () => {
    const deployed = { ...ids, txHash: 'h1' }
    expect(readRaw({ ...base, form: badForm, deployed })).toMatchObject({
      deployed,
      formInvalid: true,
    })
  })

  it('does not mark a draft whose form parses', () => {
    expect(readRaw({ ...base, deploy })?.formInvalid).toBeUndefined()
  })

  it('reads a draft stored before payment limits existed, hash included', () => {
    const stored = {
      ...base,
      form: { name: 'Ops', guardians: [{ name: 'Ann', address: G1 }] },
      deploy,
    }
    const draft = readRaw(stored)
    expect(draft?.formInvalid).toBeUndefined()
    expect(draft?.deploy).toEqual(deploy)
    expect(draft?.form).toEqual({ ...stored.form, limits: [] })
  })

  it('gives the placeholder form of an unreadable draft no limits', () => {
    expect(readRaw({ ...base, form: badForm, deploy })?.form).toEqual({
      name: '',
      guardians: [],
      limits: [],
    })
  })
})

describe('mergeStoredDeploy', () => {
  const deploy = { txHash: 'h1', submittedAt: 5 }

  it('lets storage win for the deploy and deployed fields', () => {
    const deployed = { ...ids, txHash: 'h1' }
    expect(mergeStoredDeploy(base, { ...base, deploy, deployed })).toEqual({
      ...base,
      deploy,
      deployed,
    })
  })

  it('keeps the prop form and its own hash when storage has none', () => {
    const prop = { ...base, deploy }
    expect(mergeStoredDeploy(prop, base)).toEqual(prop)
    expect(mergeStoredDeploy(prop, null)).toEqual(prop)
  })

  it('ignores a stored draft of another wallet or network', () => {
    expect(
      mergeStoredDeploy(base, { ...base, owner: 'GOTHER', deploy })
    ).toEqual(base)
    expect(
      mergeStoredDeploy(base, { ...base, network: 'mainnet', deploy })
    ).toEqual(base)
  })
})
