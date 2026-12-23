/**
 * The shared relayer's operating limits, from server-only environment
 * variables. Each has a default, so an unset (or empty) variable is not an
 * error; a value that is set but invalid is, loudly, rather than quietly
 * lifting a limit.
 *
 * Every treasury the dApp deploys names this relayer's executor, which pays
 * every transaction's fee, so these are what stands between one treasury and
 * everyone else's schedules (F10).
 */
export type RelayerLimits = {
  /** Failures in a row after which the scheduled run stops retrying a job;
   * a console Execute still can. */
  maxAutoAttempts: number
  /** Most jobs of one treasury a single run starts. The hard per-treasury
   * bound: applied by the run itself, so no way of queueing gets past it. */
  maxExecutionsPerTreasuryPerRun: number
  /** Least `interval_ledgers` a recurring schedule (max_executions > 1) may
   * have to be queued. 720 ledgers is about an hour. */
  minIntervalLedgers: number
  /** Most non-terminal jobs one treasury may have queued at once. Checked
   * at queue time as a count then an insert, so simultaneous queues can
   * overshoot it: best effort, with `maxExecutionsPerTreasuryPerRun` as the
   * bound that holds. */
  maxActiveJobsPerTreasury: number
  /** Below this the executor account gets an alert: when it runs dry, no
   * schedule anywhere can execute. */
  executorMinBalanceXlm: number
  /** Where alerts are POSTed; null means they are only logged. */
  alertWebhookUrl: string | null
}

/**
 * The relayer's own configuration is wrong. Routes answer it with a generic
 * 503 and log the detail server-side: a route must not hand configuration
 * back to its caller.
 */
export class RelayerConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RelayerConfigError'
  }
}

/**
 * How a route answers a `RelayerConfigError`: 503 with no detail, the detail
 * logged server-side only.
 */
export function relayerConfigErrorResponse(error: RelayerConfigError) {
  console.error(`[relayer] configuration error: ${error.message}`)
  return Response.json(
    { error: 'The relayer is not configured correctly.' },
    { status: 503 }
  )
}

/**
 * Whether the shared relayer pays a schedule of this shape: a one-off, or a
 * recurring schedule whose payments are at least `minIntervalLedgers`
 * apart. Closer ones could all fall due at once, and at 0 the contract
 * skips its cadence check altogether (F10). Queueing refuses the rest, and
 * Upcoming lists them as not served.
 */
export function relayerServesInterval(
  schedule: { maxExecutions: number; intervalLedgers: number },
  minIntervalLedgers: number
) {
  return (
    schedule.maxExecutions <= 1 ||
    schedule.intervalLedgers >= minIntervalLedgers
  )
}

type Env = Record<string, string | undefined>

function setting(env: Env, name: string) {
  const raw = env[name]?.trim()
  return raw ? raw : null
}

function integer(env: Env, name: string, fallback: number, min: number) {
  const raw = setting(env, name)
  if (raw === null) return fallback
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value < min) {
    throw new RelayerConfigError(
      `${name} must be an integer of at least ${min}; got "${raw}".`
    )
  }
  return value
}

function amount(env: Env, name: string, fallback: number) {
  const raw = setting(env, name)
  if (raw === null) return fallback
  const value = Number(raw)
  if (!Number.isFinite(value) || value < 0) {
    throw new RelayerConfigError(
      `${name} must be a non-negative number; got "${raw}".`
    )
  }
  return value
}

/** Its value is never echoed: a webhook URL commonly embeds a token. */
function webhookUrl(env: Env, name: string) {
  const raw = setting(env, name)
  if (raw === null) return null
  const invalid = new RelayerConfigError(`${name} must be an http(s) URL.`)
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw invalid
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw invalid
  return raw
}

export function readRelayerLimits(env: Env = process.env): RelayerLimits {
  return {
    maxAutoAttempts: integer(env, 'RELAYER_MAX_AUTO_ATTEMPTS', 8, 1),
    maxExecutionsPerTreasuryPerRun: integer(
      env,
      'RELAYER_MAX_EXECUTIONS_PER_TREASURY_PER_RUN',
      2,
      1
    ),
    minIntervalLedgers: integer(env, 'RELAYER_MIN_INTERVAL_LEDGERS', 720, 0),
    maxActiveJobsPerTreasury: integer(
      env,
      'RELAYER_MAX_ACTIVE_JOBS_PER_TREASURY',
      10,
      1
    ),
    executorMinBalanceXlm: amount(env, 'RELAYER_EXECUTOR_MIN_BALANCE_XLM', 50),
    alertWebhookUrl: webhookUrl(env, 'RELAYER_ALERT_WEBHOOK_URL'),
  }
}
