import { describe, expect, it } from 'vitest'

import { readSignInHost } from '@/lib/auth/signInHost'

function env(vars: Record<string, string | undefined>) {
  return vars as NodeJS.ProcessEnv
}

describe('readSignInHost', () => {
  it('is the first configured host, the one people should see', () => {
    expect(
      readSignInHost(
        env({
          NODE_ENV: 'production',
          AUTH_ALLOWED_HOSTS: 'smarttreasury.io,sta-dapp.vercel.app',
        })
      )
    ).toBe('smarttreasury.io')
  })

  it('tolerates spacing and case in the list', () => {
    expect(
      readSignInHost(
        env({
          NODE_ENV: 'production',
          AUTH_ALLOWED_HOSTS: '  SmartTreasury.io , sta-dapp.vercel.app ',
        })
      )
    ).toBe('smarttreasury.io')
  })

  it('keeps a port', () => {
    expect(
      readSignInHost(
        env({ NODE_ENV: 'development', AUTH_ALLOWED_HOSTS: 'localhost:3001' })
      )
    ).toBe('localhost:3001')
  })

  it('is unconfigured in production when unset or empty', () => {
    // Fail closed: there is no host to fall back to that would be right.
    expect(readSignInHost(env({ NODE_ENV: 'production' }))).toBeNull()
    expect(
      readSignInHost(env({ NODE_ENV: 'production', AUTH_ALLOWED_HOSTS: ' , ' }))
    ).toBeNull()
  })

  it('falls back to the dev server outside production', () => {
    expect(readSignInHost(env({ NODE_ENV: 'development' }))).toBe(
      'localhost:3000'
    )
    expect(readSignInHost(env({ NODE_ENV: 'test' }))).toBe('localhost:3000')
  })

  it('treats a value that is not a bare host as unconfigured', () => {
    // A URL or a path here would still be issued, then never match the
    // message pattern on the way back: every sign-in would fail with a
    // useless 401. Refusing it up front says what is wrong.
    for (const bad of [
      'https://smarttreasury.io',
      'smarttreasury.io/app',
      'smart treasury.io',
    ]) {
      expect(
        readSignInHost(env({ NODE_ENV: 'production', AUTH_ALLOWED_HOSTS: bad }))
      ).toBeNull()
    }
  })
})
