import { toReviewDigest } from '@mng-review/domain'
import type { GitService, Rules } from '@mng-review/engine'
import { type BotThread, isOpenBug } from '@mng-review/github'
import { Effect } from 'effect'
import type { PriorRun, PullRequestEvent } from './shadow-run.types'

/** What names how a run reviews its head: the commits and labels of its event, and the engine. */
export interface DigestInput {
	readonly event: Pick<PullRequestEvent, 'pr'>
	readonly baseSha: string
	readonly headSha: string
	readonly engineCommit: string | undefined
	readonly rules: Rules
}

/**
 * The digest of a run's review (`toReviewDigest`), computed by each job from its own reads.
 * `undefined` without an engine commit or a merge base: such a review is never taken as repeated.
 */
export const readReviewDigest = Effect.fn('reviewDigest.read')(function* (
	git: Pick<GitService['Service'], 'mergeBase'>,
	input: DigestInput
) {
	const { engineCommit, rules } = input
	if (engineCommit === undefined) return undefined
	return yield* git.mergeBase(input.baseSha, input.headSha).pipe(
		Effect.map(mergeBase =>
			toReviewDigest({ mergeBase, engineCommit, pr: input.event.pr, rules })
		),
		Effect.orElseSucceed(() => undefined)
	)
})

/** Events that never repeat a review, whatever the marker says. */
const NEW_REVIEW_ACTIONS = ['edited', 'ready_for_review', 'reopened'] as const

/**
 * Whether the last full review of this head against this base branch may stand for the run. Only an
 * event that asks for nothing new qualifies: a command is a request, a new base branch may have
 * dismissed what the review left, and a pull request that closed or became a draft mid-review got no
 * approval.
 */
export function mayRepeat(
	prior: PriorRun | undefined,
	event: PullRequestEvent
): boolean {
	return (
		event.pr.trigger === 'auto' &&
		!NEW_REVIEW_ACTIONS.some(action => action === event.action) &&
		prior?.digest !== undefined &&
		prior.head === event.headSha &&
		prior.base === event.pr.target
	)
}

/** What stands on a head now, beside the marker of its last review. */
export interface HeadStanding {
	/** The state of the `MNG Review` status; `undefined` without one. */
	readonly state: string | undefined
	/** The bot's threads, those another base branch's rules closed counted open. */
	readonly threads: readonly BotThread[]
	/** Someone, or a branch rule, dismissed the bot's newest review. */
	readonly dismissed: boolean
}

/**
 * Whether the head still shows what its finished review left. The marker is written before the
 * status, so a missing or `error` one means the review was not published whole. A `success` stands
 * only while nothing blocks and a `failure` only while something does: an open bug, a bug without a
 * thread or a wait. A `pending` one waits for something a run can settle, such as a base branch that
 * was allowed since. A dismissed review took its approval along.
 */
export function isStandingCurrent(
	{ state, threads, dismissed }: HeadStanding,
	prior: Pick<PriorRun, 'waiting' | 'unthreadedBugs'> | undefined
): boolean {
	if (dismissed) return false
	const blocked =
		(prior?.unthreadedBugs ?? 0) > 0 ||
		(prior?.waiting ?? []).length > 0 ||
		threads.some(
			thread => isOpenBug(thread) || (thread.sentToOwner && !thread.resolved)
		)
	return state === (blocked ? 'failure' : 'success')
}
