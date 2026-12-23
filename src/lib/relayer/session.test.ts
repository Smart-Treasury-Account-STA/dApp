import { describe, expect, it } from 'vitest'

import {
  RELAYER_SESSION_TTL_SECONDS,
  createSessionValue,
  readSessionClaim,
} from '@/lib/relayer/session'

const token = 'correct-horse-battery-staple'
const now = 1_800_000_000
const ADDRESS = 'GCWFJKLE45TMVZS42TMIYKAORKGBWE74753YPOSCC5ESJR2G2UMBXBDB'
const OTHER = 'GDU3LDGZOCJIB6MIKQWK5AICFFEWVC2FJ2BDEVXG37XXSKWIZ7OXVCAS'

describe('relayer session value', () => {
  it('reports the address and session epoch a freshly created value belongs to', () => {
    const value = createSessionValue(token, ADDRESS, 3, now)
    expect(readSessionClaim(token, value, now + 60)).toEqual({
      subject: ADDRESS,
      epoch: 3,
    })
  })

  it('lasts 7 days: accepted one second before, refused at exactly the TTL', () => {
    expect(RELAYER_SESSION_TTL_SECONDS).toBe(7 * 24 * 60 * 60)
    const value = createSessionValue(token, ADDRESS, 0, now)
    expect(
      readSessionClaim(token, value, now + RELAYER_SESSION_TTL_SECONDS - 1)
    ).toEqual({ subject: ADDRESS, epoch: 0 })
    expect(
      readSessionClaim(token, value, now + RELAYER_SESSION_TTL_SECONDS)
    ).toBeNull()
  })

  it('rejects a value signed with a different admin token', () => {
    const value = createSessionValue('other-token', ADDRESS, 0, now)
    expect(readSessionClaim(token, value, now + 60)).toBeNull()
  })

  it('rejects a tampered expiry', () => {
    const value = createSessionValue(token, ADDRESS, 0, now)
    const [subject, epoch, , mac] = value.split('.')
    expect(
      readSessionClaim(
        token,
        `${subject}.${epoch}.${now + 999_999}.${mac}`,
        now + 60
      )
    ).toBeNull()
  })

  it('rejects a tampered epoch: a revoked session cannot be moved forward', () => {
    const value = createSessionValue(token, ADDRESS, 0, now)
    const [subject, , expiry, mac] = value.split('.')
    expect(
      readSessionClaim(token, `${subject}.1.${expiry}.${mac}`, now + 60)
    ).toBeNull()
  })

  it('rejects a subject swapped into someone else’s session', () => {
    // The subject is inside the MAC'd payload precisely so this fails: one
    // address must not be reshapeable into another.
    const value = createSessionValue(token, ADDRESS, 0, now)
    const [, epoch, expiry, mac] = value.split('.')
    expect(
      readSessionClaim(token, `${OTHER}.${epoch}.${expiry}.${mac}`, now + 60)
    ).toBeNull()
  })

  it('rejects a cookie in the format before session epochs', () => {
    const value = createSessionValue(token, ADDRESS, 0, now)
    const [subject, , expiry, mac] = value.split('.')
    expect(
      readSessionClaim(token, `${subject}.${expiry}.${mac}`, now + 60)
    ).toBeNull()
  })

  it('refuses a subject that would break the field separator', () => {
    expect(() => createSessionValue(token, 'a.b', 0, now)).toThrow(
      'A session subject cannot contain the field separator.'
    )
  })

  it('refuses an epoch that is not a whole number', () => {
    expect(() => createSessionValue(token, ADDRESS, -1, now)).toThrow(
      'A session epoch must be a whole number.'
    )
  })

  it('rejects a malformed value', () => {
    expect(readSessionClaim(token, 'garbage', now)).toBeNull()
    expect(readSessionClaim(token, `${ADDRESS}.x.1.ab`, now)).toBeNull()
    expect(readSessionClaim(token, undefined, now)).toBeNull()
  })
})
