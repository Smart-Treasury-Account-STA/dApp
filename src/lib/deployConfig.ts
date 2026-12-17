import { STELLAR_CONFIG } from '@/config'

/** True when this environment cannot deploy a treasury: the factory id or the
 * shared relayer's executor address is unset. */
export const DEPLOY_NOT_CONFIGURED =
  !STELLAR_CONFIG.accountFactoryId || !STELLAR_CONFIG.relayerExecutorAddress

/** The notice shown wherever creating a treasury is unavailable for this
 * reason. */
export const DEPLOY_NOT_CONFIGURED_MESSAGE =
  'Deployment is not configured on this environment (NEXT_PUBLIC_ACCOUNT_FACTORY_ID / NEXT_PUBLIC_RELAYER_EXECUTOR_ADDRESS are unset).'
