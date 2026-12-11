import { describe, expect, it } from 'vitest'

import { RelayerConfigError, readRelayerLimits } from '@/lib/relayer/limits'

describe('readRelayerLimits', () => {
  it('defaults when nothing is configured', () => {
    expect(readRelayerLimits({})).toMatchObject({ maxAutoAttempts: 8 })
  })

  it('treats an empty value as unset, as .env.example leaves it', () => {
    expect(readRelayerLimits({ RELAYER_MAX_AUTO_ATTEMPTS: ' ' })).toMatchObject(
      { maxAutoAttempts: 8 }
    )
  })

  it('reads an override', () => {
    expect(readRelayerLimits({ RELAYER_MAX_AUTO_ATTEMPTS: '3' })).toMatchObject(
      { maxAutoAttempts: 3 }
    )
  })

  it.each(['0', '-2', '1.5', 'eight'])(
    'refuses %s rather than silently lifting the cap',
    (value) => {
      expect(() =>
        readRelayerLimits({ RELAYER_MAX_AUTO_ATTEMPTS: value })
      ).toThrow(/RELAYER_MAX_AUTO_ATTEMPTS/)
    }
  )
})

describe('readRelayerLimits — abuse limits (F10)', () => {
  it('defaults to an hour between recurring children, 10 jobs a treasury, 50 XLM, no webhook', () => {
    expect(readRelayerLimits({})).toEqual({
      maxAutoAttempts: 8,
      maxExecutionsPerTreasuryPerRun: 2,
      minIntervalLedgers: 720,
      maxActiveJobsPerTreasury: 10,
      executorMinBalanceXlm: 50,
      alertWebhookUrl: null,
    })
  })

  it('reads overrides', () => {
    expect(
      readRelayerLimits({
        RELAYER_MIN_INTERVAL_LEDGERS: '17280',
        RELAYER_MAX_ACTIVE_JOBS_PER_TREASURY: '3',
        RELAYER_EXECUTOR_MIN_BALANCE_XLM: '12.5',
        RELAYER_ALERT_WEBHOOK_URL: 'https://hooks.example.com/relayer',
      })
    ).toMatchObject({
      minIntervalLedgers: 17280,
      maxActiveJobsPerTreasury: 3,
      executorMinBalanceXlm: 12.5,
      alertWebhookUrl: 'https://hooks.example.com/relayer',
    })
  })

  it.each([
    ['RELAYER_MAX_EXECUTIONS_PER_TREASURY_PER_RUN', '0'],
    ['RELAYER_MIN_INTERVAL_LEDGERS', '-1'],
    ['RELAYER_MAX_ACTIVE_JOBS_PER_TREASURY', '0'],
    ['RELAYER_EXECUTOR_MIN_BALANCE_XLM', 'fifty'],
    ['RELAYER_ALERT_WEBHOOK_URL', 'not a url'],
    ['RELAYER_ALERT_WEBHOOK_URL', 'ftp://hooks.example.com'],
  ])('refuses %s=%s', (name, value) => {
    expect(() => readRelayerLimits({ [name]: value })).toThrow(name)
  })
})

describe('readRelayerLimits — config errors', () => {
  it('never echoes the webhook URL, which can carry a token', () => {
    const secretish = 'hooks.example.com/T000/B000/s3cr3tt0k3n'
    let caught: unknown
    try {
      readRelayerLimits({ RELAYER_ALERT_WEBHOOK_URL: secretish })
    } catch (error) {
      caught = error
    }

    expect(caught).toBeInstanceOf(RelayerConfigError)
    expect((caught as Error).message).toMatch(/RELAYER_ALERT_WEBHOOK_URL/)
    expect((caught as Error).message).not.toContain('s3cr3tt0k3n')
  })

  it('marks every invalid limit as a configuration error', () => {
    expect(() => readRelayerLimits({ RELAYER_MAX_AUTO_ATTEMPTS: '0' })).toThrow(
      RelayerConfigError
    )
  })
})
