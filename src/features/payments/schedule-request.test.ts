import { describe, expect, it } from 'vitest'

import {
  afterIntentCheck,
  afterScheduleSubmit,
  liveScheduleProblem,
  prepareSchedule,
  scheduleLabels,
  scheduleOperation,
  scheduleSummary,
} from '@/features/payments/schedule-request'
import type { ScheduleRequest } from '@/features/payments/schedule-request'

const TREASURY = 'CD6GY4UUTNPW4TUV7LDL5SELN4BBHJG4KDDT3W6G23DY6XCGM75MULMQ'
const USDC = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA'
const KOFI = 'GAK3XILRBYBMBOCZMSLL2CLR6WPQLEIOC6ZCYYPTE4OIAX3PCFFO2YMU'
const INTENT = 'ab'.repeat(32)

const projection = {
  startLedger: 1_000,
  intervalLedgers: 0,
  maxExecutions: 1,
  endLedger: 2_000,
  instants: [new Date('2027-01-15T05:00:00Z')],
}

function request(overrides: Partial<ScheduleRequest> = {}): ScheduleRequest {
  return {
    asset: USDC,
    unit: { decimals: 7, symbol: 'USDC' },
    recipient: { address: KOFI, name: 'Kofi Mensah' },
    amount: 1_200_0000000n,
    plan: { frequency: 'once', firstDate: '2027-01-15', endDate: null },
    ...overrides,
  }
}

describe('prepareSchedule', () => {
  it('signs the projected window, the amount and the policy version', () => {
    expect(
      prepareSchedule(request(), {
        intentId: INTENT,
        nonce: '7',
        policyVersion: 3,
        projection,
      })
    ).toEqual({
      asset: USDC,
      destination: KOFI,
      amount: '12000000000',
      nonce: '7',
      expectedPolicyVersion: 3,
      intentId: INTENT,
      startLedger: '1000',
      endLedger: '2000',
      maxExecutions: '1',
      intervalLedgers: '0',
    })
  })

  it('signs the interval and the count of a recurring schedule', () => {
    const draft = prepareSchedule(request(), {
      intentId: INTENT,
      nonce: '7',
      policyVersion: 3,
      projection: {
        ...projection,
        intervalLedgers: 109_963,
        maxExecutions: 12,
      },
    })
    expect(draft.intervalLedgers).toBe('109963')
    expect(draft.maxExecutions).toBe('12')
  })
})

describe('scheduleSummary', () => {
  it('states a scheduled payment, its date and that nothing is reserved', () => {
    expect(scheduleSummary(request(), projection)).toBe(
      `Schedule 1200 USDC to Kofi Mensah (${KOFI}), sent on Jan 15, 2027 at 00:00 New York time, from this treasury. Nothing is reserved: the balance must cover it on that date. The chain allows it from ledger 1000; the relayer sends it at the planned time.`
    )
  })

  it('states every payment of a recurring schedule and the total', () => {
    expect(
      scheduleSummary(
        request({
          amount: 1_500_0000000n,
          plan: {
            frequency: 'monthly',
            firstDate: '2027-01-01',
            endDate: '2027-12-01',
          },
        }),
        { ...projection, maxExecutions: 12 }
      )
    ).toBe(
      `Schedule 12 payments of 1500 USDC (18000 USDC in total) to Kofi Mensah (${KOFI}), every month from Jan 1, 2027 to Dec 1, 2027 at 00:00 New York time, from this treasury. Nothing is reserved: the balance must cover each payment on its date. The chain allows the first from ledger 1000; the relayer sends each at its planned time.`
    )
  })

  it('names an unnamed beneficiary by its full address', () => {
    expect(
      scheduleSummary(
        request({ recipient: { address: KOFI, name: null } }),
        projection
      )
    ).toContain(`1200 USDC to ${KOFI}, sent on`)
  })
})

describe('scheduleOperation', () => {
  it('is the custom-account call the confirm step shows', () => {
    expect(
      scheduleOperation(request(), TREASURY, INTENT, projection)
    ).toMatchObject({
      id: `create_scheduled_payment:${INTENT}`,
      contractId: TREASURY,
      functionName: 'create_scheduled_payment',
      args: [],
      strategy: 'custom-account',
    })
  })
})

describe('scheduleLabels', () => {
  it('titles a scheduled payment and a recurring schedule', () => {
    expect(scheduleLabels(request()).confirmedTitle).toBe('Payment scheduled')
    expect(
      scheduleLabels(
        request({
          plan: {
            frequency: 'weekly',
            firstDate: '2027-01-01',
            endDate: '2027-02-01',
          },
        })
      ).confirmedTitle
    ).toBe('Payments scheduled')
  })
})

describe('liveScheduleProblem', () => {
  function jobs(count: number, status: 'scheduled' | 'executed' | 'blocked') {
    return Array.from({ length: count }, () => ({ status }))
  }

  it('lets a schedule through below the relayer limit', () => {
    expect(liveScheduleProblem(jobs(9, 'scheduled'))).toBeNull()
  })

  it('refuses one at the limit, before anything is signed', () => {
    expect(liveScheduleProblem(jobs(10, 'scheduled'))).toBe(
      'This treasury already has 10 live scheduled payments, the most the relayer runs for one treasury. Cancel one on Upcoming payments first.'
    )
  })

  it('does not count schedules the relayer is done with', () => {
    expect(
      liveScheduleProblem([
        ...jobs(9, 'scheduled'),
        ...jobs(5, 'executed'),
        ...jobs(5, 'blocked'),
      ])
    ).toBeNull()
  })
})

describe('afterScheduleSubmit', () => {
  it('renews the intent and goes to Upcoming once confirmed', () => {
    expect(afterScheduleSubmit({ kind: 'receipt', status: 'SUCCESS' })).toEqual(
      { intent: 'renew', next: 'upcoming', notice: null }
    )
  })

  it('keeps the intent and stays on a FAILED or pending receipt', () => {
    expect(afterScheduleSubmit({ kind: 'receipt', status: 'FAILED' })).toEqual({
      intent: 'keep',
      next: 'stay',
      notice: null,
    })
  })

  it('says nothing was created when the wallet never signed', () => {
    expect(
      afterScheduleSubmit({
        kind: 'error',
        signed: false,
        submissionRejected: false,
        detail: 'The wallet refused to sign.',
      })
    ).toEqual({
      intent: 'keep',
      next: 'stay',
      notice: {
        title: 'Schedule not created',
        detail: 'The wallet refused to sign.',
      },
    })
  })

  it('keeps the intent when the outcome is unknown, so a retry is caught', () => {
    expect(
      afterScheduleSubmit({
        kind: 'error',
        signed: true,
        submissionRejected: false,
        detail: 'The poll timed out.',
      })
    ).toEqual({
      intent: 'keep',
      next: 'stay',
      notice: {
        title: 'Schedule outcome unknown',
        detail:
          'The poll timed out. Your wallet signed this schedule and it may still be created: check Upcoming payments before scheduling again. Scheduling again from this form is refused once it has been created.',
      },
    })
  })
})

describe('afterIntentCheck', () => {
  it('lets a new intent through', () => {
    expect(afterIntentCheck(false)).toEqual({ ok: true })
  })

  it('stops a form whose schedule was already created', () => {
    expect(afterIntentCheck(true)).toEqual({
      ok: false,
      notice: {
        title: 'Already scheduled',
        detail:
          'A previous schedule from this form was created. It is listed on Upcoming payments; if it shows "Not queued", queue it there.',
      },
    })
  })
})
