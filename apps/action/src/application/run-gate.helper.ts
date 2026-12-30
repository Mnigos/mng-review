import {
	gateRun,
	type PullRequestInfo,
	type ReviewConfig,
} from '@mng-review/domain'
import type { PullRequest } from '@mng-review/github'
import type { PriorRun, PullRequestEvent } from './shadow-run.types'

/**
 * Actions that start a run whatever the run count: a draft that became ready, a new base branch,
 * the only `edited` event the workflows let through, and an immediate label, the only `labeled` one.
 */
const EXEMPT_ACTIONS = ['ready_for_review', 'edited', 'labeled'] as const
export const FORK_REASON = 'fork pull request; the workflow never reviews forks'

/**
 * Why the run stops at `limits.max_runs_per_pr`, or `undefined` when it goes on: a manual trigger
 * and a pull request that just became ready for review, got an immediate label or moved to another
 * base branch are exempt. The move also shows in the last review's base, since a later event can drop
 * the waiting run of the one that announced it.
 */
export function getRunLimitReason(
	prior: PriorRun | undefined,
	limit: number,
	event: Pick<PullRequestEvent, 'action' | 'pr'>
): string | undefined {
	if (!prior || prior.runs < limit || event.pr.trigger === 'manual')
		return undefined
	if (EXEMPT_ACTIONS.some(action => action === event.action)) return undefined
	if (prior.base !== undefined && prior.base !== event.pr.target)
		return undefined
	return `run limit reached: ${prior.runs} of ${limit} runs on this pull request; a manual command still runs`
}

/**
 * The event's pull request with the labels GitHub shows now, and a draft when either says so: the
 * publish job gates with the event again, so a run the event would skip never starts here.
 */
export function toLiveInfo(
	pr: PullRequestInfo,
	live: Pick<PullRequest, 'labels' | 'draft'>
): PullRequestInfo {
	return {
		...pr,
		labels: live.labels.map(label => label.name),
		draft: pr.draft || live.draft === true,
	}
}

/**
 * Why the base rules keep this pull request from a run: a fork or a `skip` rule. `undefined` when
 * the run goes on. The publish step decides with it before any write, from its own event; the run
 * limit is the prepare step's alone (`getRunLimitReason`), since the tokens are spent by then.
 */
export function getGateReason(
	event: Pick<PullRequestEvent, 'pr'>,
	config: ReviewConfig
): string | undefined {
	if (event.pr.fork) return FORK_REASON
	return gateRun(config, event.pr)
}
