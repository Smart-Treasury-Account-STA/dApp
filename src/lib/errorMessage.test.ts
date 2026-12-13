import { describe, expect, it } from 'vitest'

import { errorMessage, toError } from './errorMessage'

describe('errorMessage', () => {
  it("reads an Error's message", () => {
    expect(errorMessage(new Error('Account not found: GABC'))).toBe(
      'Account not found: GABC'
    )
  })

  it('reads the plain object the wallet kit rejects with', () => {
    // stellar-wallets-kit 1.9.5 `parseError`: `{ code, message, ext }`.
    expect(
      errorMessage({ code: -4, message: 'The user rejected this request.' })
    ).toBe('The user rejected this request.')
  })

  it("reads a wallet API's nested { error: { message } }", () => {
    expect(
      errorMessage({ error: { code: -1, message: 'Network mismatch' } })
    ).toBe('Network mismatch')
  })

  it('reads a JSON-RPC error object', () => {
    expect(
      errorMessage({ code: -32602, message: 'invalid parameters', data: {} })
    ).toBe('invalid parameters')
  })

  it('reads a { error: string } object', () => {
    expect(errorMessage({ error: 'User declined access' })).toBe(
      'User declined access'
    )
  })

  it('passes a string through', () => {
    expect(errorMessage('Wallet locked')).toBe('Wallet locked')
  })

  it('never answers "[object Object]"', () => {
    expect(errorMessage({ code: -1 })).toBe('{"code":-1}')
    expect(errorMessage({})).toBe('Unknown error')
    expect(errorMessage(null)).toBe('Unknown error')
    expect(errorMessage(undefined)).toBe('Unknown error')
    expect(errorMessage('   ')).toBe('Unknown error')
  })

  it('falls back when an object cannot be serialised', () => {
    const cyclic: Record<string, unknown> = {}
    cyclic.self = cyclic
    expect(errorMessage(cyclic)).toBe('Unknown error')
  })

  it('names an Error that has no message', () => {
    expect(errorMessage(new TypeError())).toBe('TypeError')
  })
})

describe('toError', () => {
  it('returns an Error unchanged', () => {
    const error = new Error('boom')
    expect(toError(error)).toBe(error)
  })

  it('wraps anything else, keeping the original as the cause', () => {
    const raw = { code: -4, message: 'The user rejected this request.' }
    const error = toError(raw)
    expect(error).toBeInstanceOf(Error)
    expect(error.message).toBe('The user rejected this request.')
    expect(error.cause).toBe(raw)
  })
})
