import { GitService, type Rules } from '@mng-review/engine'
import {
	type BotThread,
	GITHUB_ACTIONS_IDENTITY,
	GitHubApiService,
	GitHubConfig,
	GitHubReviewService,
	GitHubStatusService,
	isReadIncomplete,
	OwnedIdentities,
	provideListCompleteness,
	provideOwnedIdentities,
	PublishService,
	ReplyFindService,
	SummaryReviewService,
	ThreadReplyService,
	toLogText,
	toSummaryReviews,
} from '@mng-review/github'
import { Console, Effect, FileSystem } from 'effect'
import type { CommandEventRead } from '../../application/command-run.types'
import { PrepareRunService } from '../../application/prepare-run.service'
import {
	isStandingCurrent,
	readReviewDigest,
} from '../../application/review-digest.helper'
import type {
	PreparedRun,
	PriorRun,
	PullRequestEvent,
} from '../../application/shadow-run.types'
import {
	commandTargetConfig,
	runNumberConfig,
	triggerConfig,
} from '../../infrastructure/command-run.config'
import { heldReplyConfig } from '../../infrastructure/risk-run.config'
import {
	outputPathConfig,
	writeOutputs,
} from '../../infrastructure/runner-output.client'
import {
	readEventText,
	runnerEnvironmentConfig,
	writePrepared,
} from '../../infrastructure/runner.client'
import { readCommandEvent } from './command-event.handler'

/** The prepare step's log line: the prepared status and, unless it is ready, why. */
function toPrepareLine(prepared: PreparedRun): string {
	const reason = prepared.status === 'ready' ? '' : `: ${prepared.reason}`
	return toLogText(`mng-review: prepare ${prepared.status}${reason}`)
}

/**
 * A command or reply schedule run's pull request, read again instead of the event; a closed, moved
 * or fork pull request skips the run. `undefined` for a push run.
 */
const readCommandRun = Effect.gen(function* () {
	const trigger = yield* triggerConfig
	if (trigger === 'push') return undefined
	return yield* readCommandEvent(yield* commandTargetConfig, trigger)
}).pipe(
	Effect.catchTag('ConfigError', error =>
		Effect.succeed({
			status: 'skipped',
			reason: `the command's target cannot be read: ${error.message}`,
		} satisfies CommandEventRead)
	)
)

/**
 * The prepare step of the review job: the checks before the probe and the GitHub reads over the
 * read token, with no endpoint variable and no model. The comments of every bot identity the base
 * rules own count. A push run reads its pull request again first (`getPushMismatch`). A GitHub error
 * counts as no prior run, no threads and an unchanged pull request. The authors' replies in
 * those threads are collected before any model call; a GitHub error there counts as no reply. It writes the prepared file and the step output `ready`, and never fails on an
 * outcome; the review step reports it. A reply schedule run reads its threads and replies as the
 * find step does (`ReplyFindService.readPending`).
 */
export const runPrepareStep = Effect.gen(function* () {
	const env = yield* runnerEnvironmentConfig
	const fs = yield* FileSystem.FileSystem
	const publisher = yield* PublishService
	const summaries = yield* SummaryReviewService
	const conversation = yield* ThreadReplyService
	const finder = yield* ReplyFindService
	const { identity } = yield* GitHubConfig
	const trigger = yield* triggerConfig.pipe(
		Effect.orElseSucceed(() => 'push' as const)
	)
	const converse = trigger === 'converse'
	// A reply-only run never advances the run count, so the schedule's run number shifts the batch.
	const rotation = converse
		? yield* runNumberConfig.pipe(Effect.orElseSucceed(() => 0))
		: undefined
	const readPrior = (event: PullRequestEvent, rules: Rules) =>
		Effect.gen(function* () {
			const marker = yield* summaries.readPrior(event.number)
			return { marker, complete: !(yield* isReadIncomplete) }
		}).pipe(
			provideOwnedIdentities(identity, rules.config.identity.previous),
			provideListCompleteness(rules.config.risk.enabled),
			// An entry the list left out may be a newer summary, so then this one proves no repeated review.
			Effect.map(({ marker, complete }): PriorRun | undefined =>
				marker
					? {
							runs: marker.runs,
							...(marker.head === undefined ? {} : { head: marker.head }),
							...(marker.base === undefined ? {} : { base: marker.base }),
							...(complete &&
							marker.digest !== undefined &&
							marker.finished === true &&
							marker.failed !== true
								? { digest: marker.digest }
								: {}),
							...(marker.unthreadedBugs === undefined
								? {}
								: { unthreadedBugs: marker.unthreadedBugs }),
							...(marker.needsOwner ? { waiting: marker.needsOwner } : {}),
						}
					: undefined
			),
			Effect.orElseSucceed(() => undefined)
		)
	const api = yield* GitHubApiService
	// A failed read lets the run go on: publishing reads the pull request again before it writes.
	const readPull = (event: PullRequestEvent) =>
		api.getPullRequest(event.number).pipe(Effect.orElseSucceed(() => undefined))
	const git = yield* GitService
	const readDigest = (event: PullRequestEvent, rules: Rules) =>
		readReviewDigest(git, {
			event,
			baseSha: event.baseSha,
			headSha: event.headSha,
			engineCommit: env.engineCommit,
			rules,
		})
	const statuses = yield* GitHubStatusService
	const reviews = yield* GitHubReviewService
	// Its own read, since the run's threads count as none when GitHub does not answer: here a failed
	// or incomplete read means that the pull request is reviewed. With the rating on nothing is taken as
	// repeated, since a grant that failed after the status shows in neither.
	const readCurrent = (
		event: PullRequestEvent,
		rules: Rules,
		prior: PriorRun | undefined
	) =>
		Effect.gen(function* () {
			if (rules.config.risk.enabled) return false
			const { current, identities } = yield* OwnedIdentities
			const status = yield* statuses.getStatus(event.headSha)
			const threads = yield* publisher.readThreads(
				event.number,
				event.pr.target
			)
			const newest = toSummaryReviews(
				yield* reviews.listReviews(event.number),
				identities,
				current
			).at(-1)
			if (yield* isReadIncomplete) return false
			return isStandingCurrent(
				{
					state: status?.state,
					threads,
					dismissed: newest?.state === 'DISMISSED',
				},
				prior
			)
		}).pipe(
			provideOwnedIdentities(identity, rules.config.identity.previous),
			provideListCompleteness(rules.config.risk.enabled),
			Effect.orElseSucceed(() => false)
		)
	// A re-run is how a person repairs a review that went wrong, so only a first attempt is skipped.
	const firstAttempt = (env.runAttempt ?? '1') === '1'
	const readThreads = (event: PullRequestEvent, rules: Rules) =>
		publisher.readThreads(event.number).pipe(
			provideOwnedIdentities(identity, rules.config.identity.previous),
			provideListCompleteness(rules.config.risk.enabled),
			Effect.orElseSucceed(() => [])
		)
	const readReplies = (
		event: PullRequestEvent,
		rules: Rules,
		threads: readonly BotThread[],
		prior: PriorRun | undefined
	) =>
		conversation
			.collect({
				pullNumber: event.number,
				threads,
				rotation: rotation ?? prior?.runs ?? 0,
				waiting: prior?.waiting ?? [],
				...(isNaming(rules) ? { naming: true } : {}),
			})
			.pipe(
				provideOwnedIdentities(identity, rules.config.identity.previous),
				provideListCompleteness(rules.config.risk.enabled)
			)
	// The schedule's own read: the waiting list from every summary and the bot's answers.
	/** With a rating from the app, answers name replies, so older unnamed replies count too. */
	const isNaming = (rules: Rules) =>
		rules.config.risk.enabled &&
		identity.login !== GITHUB_ACTIONS_IDENTITY.login
	const held = yield* heldReplyConfig.pipe(
		Effect.orElseSucceed(() => undefined)
	)
	const readPending = (event: PullRequestEvent, rules: Rules) =>
		finder
			.readPending({
				pullNumber: event.number,
				rotation: rotation ?? 0,
				// A dispatched reply and older unnamed ones only matter while answers name replies.
				...(isNaming(rules)
					? { naming: true, ...(held === undefined ? {} : { held }) }
					: {}),
			})
			.pipe(
				provideOwnedIdentities(identity, rules.config.identity.previous),
				provideListCompleteness(rules.config.risk.enabled),
				Effect.orElseSucceed(() => ({ threads: [], replies: [] }))
			)
	const command = yield* readCommandRun
	const prepared: PreparedRun =
		command?.status === 'skipped'
			? command
			: yield* PrepareRunService.use(service =>
					service.prepare({
						eventName: env.eventName,
						readEvent: readEventText(env.eventPath).pipe(
							Effect.provideService(FileSystem.FileSystem, fs)
						),
						readPrior,
						...(converse
							? { converse, readPending }
							: { readThreads, readReplies }),
						...(command
							? { event: command.event }
							: {
									readPull,
									...(firstAttempt ? { readDigest, readCurrent } : {}),
								}),
					})
				)
	yield* writePrepared(env.preparedPath, prepared)
	yield* Console.log(toPrepareLine(prepared))
	yield* writeOutputs(yield* outputPathConfig, {
		ready: String(prepared.status === 'ready'),
	})
})
