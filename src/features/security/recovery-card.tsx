import type { ReactNode } from 'react'

import { CircleCheck } from 'lucide-react'

import { Button } from '@/components/ui/button'
import {
  type RecoveryItem,
  type RecoveryReview,
  type RecoveryView,
  type StartState,
  finalizeCaption,
} from '@/features/security/security-state'
import { walletApprovalCountLabel } from '@/lib/display'

export type RecoveryActions = {
  busy: boolean
  /** Worded dates, from the read's ledger: `null` when unknown. */
  when: (ledger: number) => string | null
  /** When the connected guardian becomes active, already worded. */
  activeFrom: string | null
  onStart: () => void
  onApprove: (requestId: string) => void
  onCancel: (requestId: string) => void
  onFinalize: (requestId: string) => void
  onApply: (requestId: string) => void
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="m-0 font-medium">{children}</dd>
    </>
  )
}

function ActiveFrom({ activeFrom }: { activeFrom: string | null }) {
  return (
    <span className="text-muted-foreground text-[13px]">
      {activeFrom
        ? `Your guardian role is active from ${activeFrom}`
        : 'Your guardian role is active about 24 hours after it was added'}
    </span>
  )
}

function GuardianUnreadable() {
  return (
    <span className="text-warning text-[13px] font-medium">
      Could not read your guardian status.
    </span>
  )
}

/**
 * A request the app did not shape: everything `apply_recovery` would
 * install, in full, and why the app offers no Approve, Finalize or Apply.
 */
function ReviewBlock({ review }: { review: RecoveryReview }) {
  return (
    <div className="border-danger/40 bg-card flex flex-col gap-2 rounded-lg border p-3 text-[13px]">
      <strong className="text-danger font-semibold">
        This request installs signers or policies other than the new wallet.
        Review it outside the app.
      </strong>
      <span className="text-muted-foreground">
        Applied, it makes these the treasury&apos;s only signers and policies:
      </span>
      <ul className="m-0 flex list-none flex-col gap-1 p-0">
        {review.signers.map((signer, index) => (
          <li className="break-all" key={`signer-${index}`}>
            {signer.kind === 'delegated' ? (
              <>
                Signer <span className="font-mono">{signer.address}</span>
              </>
            ) : signer.kind === 'external' ? (
              <>
                Key <span className="font-mono">{signer.keyHex}</span> checked
                by <span className="font-mono">{signer.verifier}</span>
              </>
            ) : (
              'A signer the app could not read'
            )}
          </li>
        ))}
        {review.policies.map((policy) => (
          <li className="break-all" key={`policy-${policy}`}>
            Policy <span className="font-mono">{policy}</span>
          </li>
        ))}
        {review.unreadablePolicies ? (
          <li>Policies the app could not read</li>
        ) : null}
      </ul>
    </div>
  )
}

function OpenRequest({
  actions,
  item,
}: {
  actions: RecoveryActions
  item: Extract<RecoveryItem, { kind: 'open' }>
}) {
  const opened =
    item.openedLedger !== null ? actions.when(item.openedLedger) : null
  const from = actions.when(item.earliestLedger)
  const caption = finalizeCaption(item)

  return (
    <div className="bg-warning-soft flex flex-col gap-4 rounded-xl p-4">
      <strong className="text-warning text-sm">Recovery in progress</strong>
      <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-[13px]">
        {opened ? <Row label="Opened">{opened}</Row> : null}
        <Row label="New wallet">
          <span className="font-mono break-all">{item.newWallet}</span>
        </Row>
        <Row label="Approvals">
          {item.liveApprovals} of {item.threshold}
        </Row>
        <Row label="Can be finalized from">
          {from ?? 'About 24 hours after it opened'}
        </Row>
      </dl>

      {item.review ? (
        <ReviewBlock review={item.review} />
      ) : item.approval === 'unreadable' ? (
        <GuardianUnreadable />
      ) : item.approval === 'can-approve' ? (
        <div className="flex flex-wrap items-center gap-3">
          <Button
            disabled={actions.busy}
            onClick={() => actions.onApprove(item.requestId)}
          >
            Approve recovery
          </Button>
          <span className="text-muted-foreground text-[13px]">
            {walletApprovalCountLabel(1)}
          </span>
        </div>
      ) : item.approval === 'approved' ? (
        <span className="text-success flex items-center gap-1.5 text-[13px] font-medium">
          <CircleCheck aria-hidden size={16} strokeWidth={1.8} />
          You approved this recovery.
        </span>
      ) : item.approval === 'approved-not-counted' ? (
        <span className="text-warning text-[13px] font-medium">
          Your approval no longer counts: you are not a guardian anymore.
        </span>
      ) : item.approval === 'activating' ? (
        <div className="flex flex-wrap items-center gap-3">
          <Button disabled>Approve recovery</Button>
          <ActiveFrom activeFrom={actions.activeFrom} />
        </div>
      ) : null}

      <div className="border-warning/30 flex flex-wrap items-center justify-between gap-3 border-t pt-4">
        {item.review ? (
          <span className="text-muted-foreground text-[13px]">
            {item.canCancel
              ? 'As the recovery admin, you can cancel it.'
              : 'Only the recovery admin can cancel it.'}
          </span>
        ) : (
          <span className="flex flex-wrap items-center gap-3">
            <Button
              disabled={actions.busy || !item.finalizable}
              onClick={() => actions.onFinalize(item.requestId)}
              variant="outline"
            >
              Finalize recovery
            </Button>
            <span className="text-muted-foreground text-[13px]">
              {caption ?? walletApprovalCountLabel(2)}
            </span>
          </span>
        )}
        {item.canCancel ? (
          <Button
            disabled={actions.busy}
            onClick={() => actions.onCancel(item.requestId)}
            variant="destructive"
          >
            Cancel recovery
          </Button>
        ) : null}
      </div>
    </div>
  )
}

function FinalizedRequest({
  actions,
  item,
}: {
  actions: RecoveryActions
  item: Extract<RecoveryItem, { kind: 'finalized' }>
}) {
  return (
    <div className="bg-warning-soft flex flex-col gap-3 rounded-xl p-4">
      <strong className="text-warning text-sm">
        Recovery finalized, not applied yet.
      </strong>
      <span className="text-[13px]">
        The new wallet{' '}
        <span className="font-mono break-all">{item.newWallet}</span> becomes
        the owner once the recovery is applied. Anyone can apply it.
      </span>
      {item.review ? (
        <ReviewBlock review={item.review} />
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <Button
            disabled={actions.busy}
            onClick={() => actions.onApply(item.requestId)}
          >
            Apply recovery
          </Button>
          <span className="text-muted-foreground text-[13px]">
            {walletApprovalCountLabel(1)}
          </span>
        </div>
      )}
    </div>
  )
}

function StartButton({
  actions,
  start,
}: {
  actions: RecoveryActions
  start: StartState
}) {
  if (start === 'can-start') {
    return (
      <Button disabled={actions.busy} onClick={actions.onStart}>
        Start a recovery
      </Button>
    )
  }
  if (start === 'activating') {
    return (
      <span className="flex flex-wrap items-center gap-3">
        <ActiveFrom activeFrom={actions.activeFrom} />
        <Button disabled>Start a recovery</Button>
      </span>
    )
  }
  if (start === 'unreadable') return <GuardianUnreadable />
  return null
}

/**
 * The Recovery card. "No recovery request found" is said only after a
 * complete read; a failed one says so instead.
 */
export function RecoveryCard({
  actions,
  className,
  eventsTruncated,
  moreRequests,
  view,
}: {
  actions: RecoveryActions
  className: string
  eventsTruncated: boolean
  /** The derived-id probe stopped at its cap: more may exist. */
  moreRequests: boolean
  view: RecoveryView
}) {
  return (
    <section aria-label="Recovery" className={className}>
      <h2 className="m-0 text-base font-semibold">Recovery</h2>
      {view.kind === 'loading' ? (
        <span className="text-muted-foreground text-sm">
          Reading the recovery requests…
        </span>
      ) : view.kind === 'unreadable' ? (
        <span className="text-warning text-sm font-medium">
          Could not read the recovery requests.
        </span>
      ) : view.kind === 'idle' ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="text-muted-foreground text-sm">
            No recovery request found.
          </span>
          <StartButton actions={actions} start={view.start} />
        </div>
      ) : (
        <>
          {view.items.map((item) =>
            item.kind === 'open' ? (
              <OpenRequest actions={actions} item={item} key={item.requestId} />
            ) : (
              <FinalizedRequest
                actions={actions}
                item={item}
                key={item.requestId}
              />
            )
          )}
          {view.start ? (
            <div className="flex flex-wrap items-center justify-end gap-3">
              <StartButton actions={actions} start={view.start} />
            </div>
          ) : null}
        </>
      )}
      {moreRequests && view.kind !== 'loading' ? (
        <span className="text-warning text-xs font-medium">
          More recovery requests exist than the app lists. Review them outside
          the app.
        </span>
      ) : null}
      {eventsTruncated && view.kind !== 'loading' ? (
        <span className="text-muted-foreground text-xs">
          Only part of the recent events could be read: a recovery opened
          outside this app may be missing.
        </span>
      ) : null}
    </section>
  )
}
