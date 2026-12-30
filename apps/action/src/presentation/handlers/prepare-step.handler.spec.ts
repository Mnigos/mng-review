import { layer } from '@effect/vitest'
import { RulesService } from '@mng-review/engine'
import {
	GITHUB_ACTIONS_IDENTITY,
	GitHubApiError,
	GitHubConfig,
	GitHubReadConfigLive,
	ListCompleteness,
	MAX_REPLY_THREADS,
	parseSummaryMarker,
	type PullRequest,
	ReplyFindService,
	SummaryReviewService,
	ThreadReplyService,
	toMarkerComment,
} from '@mng-review/github'
import { ConfigProvider, Effect, FileSystem, Layer } from 'effect'
// oxlint-disable-next-line no-restricted-imports -- The test brief requires these existing unexported GitHub fixtures.
import {
	appSummary,
	botClosedReviewThread,
	reviewThread,
	summaryReview,
	SUMMARY_MARKER,
	threadReply,
} from '../../../../../packages/github/src/shared/mocks/publish-test.helper'
// oxlint-disable-next-line no-restricted-imports -- The test brief requires shared GitHub reply fixtures.
import {
	pendingReply,
	pendingReviewThread,
} from '../../../../../packages/github/src/shared/mocks/thread-reply-test.helper'
import { PrepareRunServiceLive } from '../../application/prepare-run.service'
import { parsePreparedRun } from '../../infrastructure/prepared-run.parser'
import {
	cleanupRepos,
	FileSystemLayer,
} from '../../shared/mocks/git-test.helper'
import { stepFixture } from '../../shared/mocks/step-test.helper'
import { runPrepareStep } from './prepare-step.handler'
import { runPublishStep } from './publish-step.handler'

afterEach(() => {
	cleanupRepos()
})

layer(FileSystemLayer)('prepare step', test => {
	test.effect(
		'GitHub read errors still write ready without prior runs or threads',
		() =>
			Effect.gen(function* () {
				const fixture = stepFixture()
				const fs = yield* FileSystem.FileSystem
				const error = new GitHubApiError({
					operation: 'read',
					reason: 'unavailable',
					status: 503,
				})
				fixture.api.failures.listThreads.push(error)
				fixture.api.failures.listComments.push(error)
				fixture.api.failures.getPullRequest.push(error)
				yield* runPrepareStep.pipe(
					Effect.provide(
						PrepareRunServiceLive.pipe(Layer.provide(fixture.rulesLayer))
					),
					Effect.provide(fixture.publisherLayer),
					Effect.provide(fixture.envLayer())
				)
				expect(
					yield* parsePreparedRun(
						yield* fs.readFileString(fixture.paths.prepared)
					)
				).toMatchObject({ status: 'ready', threads: [] })
				const text = yield* fs.readFileString(fixture.paths.prepared)
				expect(JSON.parse(text)).not.toHaveProperty('prior')
				expect(JSON.parse(text)).not.toHaveProperty('rules')
				expect(fixture.api.reads).toEqual(['getPullRequest:17'])
				expect(fixture.loads).toEqual([fixture.base])
				expect(yield* fs.readFileString(fixture.paths.output)).toBe(
					'ready=true\n'
				)
				expect(fixture.api.writes).toEqual([])
			})
	)
	test.effect(
		'serializes only bot-owned unedited threads with valid markers',
		() =>
			Effect.gen(function* () {
				const fixture = stepFixture()
				const bot = reviewThread()
				fixture.api.threads.push(
					{ ...bot, id: 'owned' },
					{
						...bot,
						id: 'human',
						comments: {
							totalCount: 1,
							nodes: bot.comments.nodes.map(comment => ({
								...comment,
								author: { __typename: 'User', login: 'contributor' },
							})),
						},
					},
					{
						...bot,
						id: 'edited',
						comments: {
							totalCount: 1,
							nodes: bot.comments.nodes.map(comment => ({
								...comment,
								editor: { __typename: 'User', login: 'contributor' },
							})),
						},
					},
					{
						...bot,
						id: 'broken',
						comments: {
							totalCount: 1,
							nodes: bot.comments.nodes.map(comment => ({
								...comment,
								body: 'ordinary comment',
							})),
						},
					}
				)
				yield* runPrepareStep.pipe(
					Effect.provide(
						PrepareRunServiceLive.pipe(Layer.provide(fixture.rulesLayer))
					),
					Effect.provide(fixture.publisherLayer),
					Effect.provide(fixture.envLayer())
				)
				const fs = yield* FileSystem.FileSystem
				const prepared = yield* parsePreparedRun(
					yield* fs.readFileString(fixture.paths.prepared)
				)
				expect(prepared.status).toBe('ready')
				if (prepared.status === 'ready')
					expect(prepared.threads.map(thread => thread.id)).toEqual(['owned'])
				expect(fixture.api.writes).toEqual([])
			})
	)
})

layer(Layer.empty)('prepare configuration', test => {
	for (const token of [undefined, '', '   '])
		test.effect(`requires GITHUB_TOKEN when ${JSON.stringify(token)}`, () =>
			Effect.gen(function* () {
				expect(
					yield* GitHubConfig.pipe(
						Effect.provide(GitHubReadConfigLive),
						Effect.provide(
							ConfigProvider.layer(
								ConfigProvider.fromEnvRecord({
									GITHUB_REPOSITORY: 'example/project',
									...(token === undefined ? {} : { GITHUB_TOKEN: token }),
								})
							)
						),
						Effect.flip
					)
				).toMatchObject({ _tag: 'ConfigError', source: 'GITHUB_TOKEN' })
			})
		)
})

layer(FileSystemLayer)('prepare app identity from base rules', test => {
	for (const previous of [[], ['github-actions']])
		test.effect(
			`base identity.previous=${previous.join(',')} controls prior summary and threads`,
			() =>
				Effect.gen(function* () {
					const fixture = stepFixture(previous, true, true)
					fixture.repo.write(
						'.mng/review.yml',
						`identity: {previous: ${previous.length ? '[]' : '[github-actions]'}}`
					)
					fixture.repo.commit()
					fixture.api.threads.push(reviewThread())
					fixture.api.comments.push(
						appSummary(
							{ ...SUMMARY_MARKER, runs: 3, head: 'earlier-head' },
							{ author: { __typename: 'Bot', login: 'github-actions' } }
						)
					)
					yield* runPrepareStep.pipe(
						Effect.provide(
							PrepareRunServiceLive.pipe(Layer.provide(fixture.rulesLayer))
						),
						Effect.provide(fixture.publisherLayer),
						Effect.provide(fixture.envLayer())
					)
					const prepared = yield* parsePreparedRun(
						yield* (yield* FileSystem.FileSystem).readFileString(
							fixture.paths.prepared
						)
					)
					expect(fixture.loads).toEqual([fixture.base])
					expect(prepared.status).toBe('ready')
					if (prepared.status !== 'ready') return
					expect(prepared.threads).toHaveLength(previous.length ? 1 : 0)
					expect(prepared.prior).toEqual(
						previous.length ? { runs: 3, head: 'earlier-head' } : undefined
					)
					expect(fixture.api.writes).toEqual([])
				})
		)
})

layer(FileSystemLayer)('prepare command target', test => {
	for (const [scenario, reason] of [
		[
			'new head',
			'the pull request has a new head since the command; comment again to review it',
		],
		[
			'retargeted',
			'the pull request moved to another base branch since the command; comment again to review it',
		],
		[
			'missing base ref',
			'the pull request moved to another base branch since the command; comment again to review it',
		],
		['unchanged', undefined],
	] as const)
		test.effect(
			`reads the pull request again and ${scenario} controls readiness beyond the push cap`,
			() =>
				Effect.gen(function* () {
					const fixture = stepFixture()
					const pr = fixture.api.command.pullRequest
					fixture.api.command.pullRequest = {
						...pr,
						base: {
							...pr.base,
							sha: fixture.base,
							ref: scenario === 'retargeted' ? 'develop' : 'main',
						},
						head: {
							...pr.head,
							sha: scenario === 'new head' ? 'c'.repeat(40) : fixture.head,
						},
					}
					fixture.api.comments.push(
						appSummary(
							{
								...SUMMARY_MARKER,
								runs: fixture.rules.config.limits.max_runs_per_pr,
								head: fixture.base,
								base: 'main',
							},
							{ author: { __typename: 'Bot', login: 'github-actions' } }
						)
					)
					yield* runPrepareStep.pipe(
						Effect.provide(
							PrepareRunServiceLive.pipe(Layer.provide(fixture.rulesLayer))
						),
						Effect.provide(fixture.publisherLayer),
						Effect.provide(
							fixture.envLayer({
								GITHUB_EVENT_NAME: 'issue_comment',
								GITHUB_EVENT_PATH: `${fixture.repo.root}/missing.json`,
								MNG_REVIEW_TRIGGER: 'command',
								MNG_REVIEW_TARGET_PR: '17',
								MNG_REVIEW_TARGET_BASE: fixture.base,
								...(scenario === 'missing base ref'
									? {}
									: { MNG_REVIEW_TARGET_BASE_REF: 'main' }),
								MNG_REVIEW_TARGET_HEAD: fixture.head,
								MNG_REVIEW_COMMAND_DEPTH: 'quick',
							})
						)
					)
					const fs = yield* FileSystem.FileSystem
					const prepared = yield* parsePreparedRun(
						yield* fs.readFileString(fixture.paths.prepared)
					)
					expect(prepared).toMatchObject(
						reason === undefined
							? {
									status: 'ready',
									event: {
										number: 17,
										baseSha: fixture.base,
										headSha: fixture.head,
										pr: { trigger: 'manual', depth: 'quick' },
									},
									prior: {
										runs: fixture.rules.config.limits.max_runs_per_pr,
										head: fixture.base,
										base: 'main',
									},
								}
							: { status: 'skipped', reason }
					)
					expect(yield* fs.readFileString(fixture.paths.output)).toBe(
						`ready=${reason === undefined}\n`
					)
					expect(fixture.api.reads).toEqual(['getPullRequest:17'])
					expect(fixture.loads).toEqual(
						reason === undefined ? [fixture.base] : []
					)
					expect(fixture.api.writes).toEqual([])
				})
		)
})

layer(FileSystemLayer)('prepare author replies', test => {
	for (const failure of [
		undefined,
		'getCollaboratorRole',
		'listThreadComments',
	] as const)
		test.effect(`writes prepared replies, GitHub failure=${failure}`, () =>
			Effect.gen(function* () {
				const fixture = stepFixture()
				const fs = yield* FileSystem.FileSystem
				fixture.api.command.role = 'write'
				fixture.api.threads.push(pendingReviewThread())
				if (failure)
					fixture.api.failures[failure].push(
						new GitHubApiError({
							operation: failure,
							reason: 'unavailable',
							status: 503,
						})
					)
				yield* runPrepareStep.pipe(
					Effect.provide(
						PrepareRunServiceLive.pipe(Layer.provide(fixture.rulesLayer))
					),
					Effect.provide(fixture.publisherLayer),
					Effect.provide(fixture.envLayer())
				)
				const prepared = yield* parsePreparedRun(
					yield* fs.readFileString(fixture.paths.prepared)
				)
				expect(prepared.status).toBe('ready')
				if (prepared.status === 'ready')
					expect(prepared.replies ?? []).toEqual(
						failure ? [] : [pendingReply()]
					)
				expect(fixture.api.writes).toEqual([])
			})
		)
})

layer(FileSystemLayer)('prepare owner waiting', test => {
	test.effect(
		'carries marker waiting ids and omits their replies from the prepared file',
		() =>
			Effect.gen(function* () {
				const fixture = stepFixture()
				fixture.api.command.role = 'write'
				fixture.api.threads.push(
					pendingReviewThread(),
					pendingReviewThread({ id: 'active-thread' })
				)
				fixture.api.comments.push(
					appSummary(
						{
							...SUMMARY_MARKER,
							head: fixture.base,
							needsOwner: ['thread'],
						},
						{ author: { __typename: 'Bot', login: 'github-actions' } }
					)
				)
				yield* runPrepareStep.pipe(
					Effect.provide(
						PrepareRunServiceLive.pipe(Layer.provide(fixture.rulesLayer))
					),
					Effect.provide(fixture.publisherLayer),
					Effect.provide(fixture.envLayer())
				)
				const fs = yield* FileSystem.FileSystem
				const prepared = yield* parsePreparedRun(
					yield* fs.readFileString(fixture.paths.prepared)
				)
				expect(prepared.status).toBe('ready')
				if (prepared.status !== 'ready') return
				expect(prepared.prior?.waiting).toEqual(['thread'])
				expect(prepared.replies).toEqual([
					pendingReply({ threadId: 'active-thread' }),
				])
				expect(fixture.api.reads).not.toContain('listThreadComments:thread')
				expect(fixture.api.writes).toEqual([])
			})
	)
})

layer(FileSystemLayer)('prepare converse target', test => {
	for (const scenario of [
		'moved',
		'new base',
		'skip label',
		'draft',
		'closed',
		'fork',
		'no reply',
	] as const)
		test.effect(`converse preparation handles ${scenario}`, () =>
			Effect.gen(function* () {
				const fixture = stepFixture()
				const pr = fixture.api.command.pullRequest
				fixture.api.command.pullRequest = {
					...pr,
					state: scenario === 'closed' ? 'closed' : 'open',
					draft: scenario === 'draft',
					labels: [
						{ name: fixture.rules.config.skip.labels[0] ?? 'skip-review' },
					],
					base: {
						...pr.base,
						sha: scenario === 'new base' ? 'd'.repeat(40) : fixture.base,
					},
					head: {
						...pr.head,
						sha: scenario === 'moved' ? 'c'.repeat(40) : fixture.head,
						repo: {
							full_name:
								scenario === 'fork' ? 'example/fork' : pr.base.repo.full_name,
						},
					},
				}
				fixture.api.command.role = 'write'
				if (scenario !== 'no reply')
					fixture.api.threads.push(pendingReviewThread())
				fixture.api.comments.push(
					appSummary(
						{
							...SUMMARY_MARKER,
							head: fixture.base,
							runs: fixture.rules.config.limits.max_runs_per_pr,
							manualRuns: 3,
						},
						{ author: { __typename: 'Bot', login: 'github-actions' } }
					)
				)
				yield* runPrepareStep.pipe(
					Effect.provide(
						PrepareRunServiceLive.pipe(Layer.provide(fixture.rulesLayer))
					),
					Effect.provide(fixture.publisherLayer),
					Effect.provide(
						fixture.envLayer({
							GITHUB_EVENT_NAME: 'schedule',
							MNG_REVIEW_TRIGGER: 'converse',
							MNG_REVIEW_TARGET_PR: '17',
							MNG_REVIEW_TARGET_BASE: fixture.base,
							MNG_REVIEW_TARGET_HEAD: fixture.head,
						})
					)
				)
				const fs = yield* FileSystem.FileSystem
				const prepared = yield* parsePreparedRun(
					yield* fs.readFileString(fixture.paths.prepared)
				)
				expect(prepared.status).toBe(
					scenario === 'skip label' ? 'ready' : 'skipped'
				)
				if (scenario === 'new base')
					expect(prepared).toMatchObject({
						status: 'skipped',
						reason:
							'the pull request has a new base since the schedule listed it; the next run reads it again',
					})
				if (prepared.status === 'ready') {
					expect(prepared.replies).toEqual([pendingReply()])
					expect(prepared.prior?.runs).toBe(
						fixture.rules.config.limits.max_runs_per_pr
					)
				}
				expect(yield* fs.readFileString(fixture.paths.output)).toBe(
					`ready=${scenario === 'skip label'}\n`
				)
				expect(fixture.api.reads).toContain('getPullRequest:17')
				expect(fixture.api.writes).toEqual([])
			})
		)
	for (const rotation of [0, 1])
		test.effect(
			`uses schedule run number ${rotation} to rotate pending threads`,
			() =>
				Effect.gen(function* () {
					const fixture = stepFixture()
					const pr = fixture.api.command.pullRequest
					fixture.api.command.pullRequest = {
						...pr,
						base: { ...pr.base, sha: fixture.base },
						head: { ...pr.head, sha: fixture.head },
					}
					fixture.api.command.role = 'write'
					fixture.api.threads.push(
						...Array.from({ length: MAX_REPLY_THREADS + 1 }, (_, index) =>
							pendingReviewThread({ id: `thread-${index}` })
						)
					)
					yield* runPrepareStep.pipe(
						Effect.provide(
							PrepareRunServiceLive.pipe(Layer.provide(fixture.rulesLayer))
						),
						Effect.provide(fixture.publisherLayer),
						Effect.provide(
							fixture.envLayer({
								GITHUB_EVENT_NAME: 'schedule',
								MNG_REVIEW_TRIGGER: 'converse',
								MNG_REVIEW_TARGET_PR: '17',
								MNG_REVIEW_TARGET_BASE: fixture.base,
								MNG_REVIEW_TARGET_HEAD: fixture.head,
								...(rotation ? { GITHUB_RUN_NUMBER: String(rotation) } : {}),
							})
						)
					)
					const prepared = yield* parsePreparedRun(
						yield* (yield* FileSystem.FileSystem).readFileString(
							fixture.paths.prepared
						)
					)
					expect(prepared.status).toBe('ready')
					if (prepared.status !== 'ready') return
					expect(prepared.replies).toHaveLength(MAX_REPLY_THREADS)
					expect(prepared.replies?.[0]?.threadId).toBe(
						`thread-${rotation === 0 ? 0 : MAX_REPLY_THREADS}`
					)
				})
		)
})

layer(FileSystemLayer)('prepare named converse', test => {
	for (const scenario of ['app', 'off', 'job token'] as const)
		test.effect(
			`${scenario} forwards naming and the dispatched reply only for an enabled app rating`,
			() =>
				Effect.gen(function* () {
					const fixture = stepFixture([], scenario !== 'job token')
					const pr = fixture.api.command.pullRequest
					fixture.api.command.pullRequest = {
						...pr,
						base: { ...pr.base, sha: fixture.base },
						head: { ...pr.head, sha: fixture.head },
					}
					const rules = {
						...fixture.rules,
						config: {
							...fixture.rules.config,
							risk: {
								...fixture.rules.config.risk,
								enabled: scenario !== 'off',
							},
						},
					}
					const readPendingSpy = vi.fn(() =>
						Effect.succeed({ threads: [], replies: [pendingReply()] })
					)
					yield* runPrepareStep.pipe(
						Effect.provideService(ReplyFindService, {
							readPending: readPendingSpy,
							find: () => Effect.die('unused'),
						}),
						Effect.provide(
							PrepareRunServiceLive.pipe(
								Layer.provide(
									Layer.succeed(RulesService, {
										load: () => Effect.succeed(rules),
									})
								)
							)
						),
						Effect.provide(fixture.publisherLayer),
						Effect.provide(
							fixture.envLayer({
								GITHUB_EVENT_NAME: 'workflow_dispatch',
								MNG_REVIEW_TRIGGER: 'converse',
								MNG_REVIEW_TARGET_PR: '17',
								MNG_REVIEW_TARGET_BASE: fixture.base,
								MNG_REVIEW_TARGET_HEAD: fixture.head,
								MNG_REVIEW_HELD_REPLY: '42',
							})
						)
					)
					expect(readPendingSpy).toHaveBeenCalledOnce()
					expect(readPendingSpy).toHaveBeenCalledWith({
						pullNumber: 17,
						rotation: 0,
						...(scenario === 'app' ? { naming: true, held: 42 } : {}),
					})
				})
		)
})

layer(FileSystemLayer)('prepare step null nodes', test => {
	for (const riskEnabled of [false, true])
		test.effect(
			`a review thread GitHub lists as a null node ${riskEnabled ? 'fails the thread read while the rules rate' : 'is left out while the rules do not rate'}`,
			() =>
				Effect.gen(function* () {
					const fixture = stepFixture(
						undefined,
						false,
						false,
						undefined,
						undefined,
						undefined,
						riskEnabled
					)
					fixture.api.threads.push({ ...reviewThread(), id: 'owned' })
					fixture.api.nullNodes.threads = 1
					yield* runPrepareStep.pipe(
						Effect.provide(
							PrepareRunServiceLive.pipe(Layer.provide(fixture.rulesLayer))
						),
						Effect.provide(fixture.publisherLayer),
						Effect.provide(fixture.envLayer())
					)
					const prepared = yield* parsePreparedRun(
						yield* (yield* FileSystem.FileSystem).readFileString(
							fixture.paths.prepared
						)
					)
					expect(prepared).toMatchObject({ status: 'ready' })
					if (prepared.status === 'ready')
						expect(prepared.threads.map(thread => thread.id)).toEqual(
							riskEnabled ? [] : ['owned']
						)
				})
		)
})

layer(FileSystemLayer)('prepare step list completeness', test => {
	for (const riskEnabled of [false, true])
		for (const converse of [false, true])
			test.effect(
				`${converse ? 'a converse run reads the prior run and its pending replies' : 'a review run reads the prior run and the replies'} with complete lists only while the rules rate: ${riskEnabled}`,
				() =>
					Effect.gen(function* () {
						const fixture = stepFixture(
							undefined,
							false,
							false,
							undefined,
							undefined,
							undefined,
							riskEnabled
						)
						const pr = fixture.api.command.pullRequest
						fixture.api.command.pullRequest = {
							...pr,
							base: { ...pr.base, sha: fixture.base },
							head: { ...pr.head, sha: fixture.head },
						}
						fixture.api.command.role = 'write'
						const seen: boolean[] = []
						const readPriorSpy = vi.fn(() =>
							ListCompleteness.pipe(
								Effect.map(reading => {
									seen.push(reading.complete)
									return undefined
								})
							)
						)
						const collectSpy = vi.fn(() =>
							ListCompleteness.pipe(
								Effect.map(reading => {
									seen.push(reading.complete)
									return []
								})
							)
						)
						const readPendingSpy = vi.fn(() =>
							ListCompleteness.pipe(
								Effect.map(reading => {
									seen.push(reading.complete)
									return { threads: [], replies: [] }
								})
							)
						)
						yield* runPrepareStep.pipe(
							Effect.provide(
								PrepareRunServiceLive.pipe(Layer.provide(fixture.rulesLayer))
							),
							Effect.provide(
								Layer.mergeAll(
									Layer.succeed(SummaryReviewService, {
										write: () => Effect.die('the prepare step never publishes'),
										readPrior: readPriorSpy,
										publishStatus: () =>
											Effect.die('the prepare step writes no status'),
										readWaiting: () =>
											Effect.die('the prepare step reads no waiting list'),
										reserveManualRun: () =>
											Effect.die('the prepare step reserves no run'),
									}),
									Layer.succeed(ThreadReplyService, {
										collect: collectSpy,
										apply: () => Effect.die('the prepare step never answers'),
										getSentToOwner: () =>
											Effect.die('the prepare step reads no owner list'),
										getCleared: () =>
											Effect.die('the prepare step clears no wait'),
										resolveUnsettled: () =>
											Effect.die('the prepare step settles no answer'),
										settle: () =>
											Effect.die('the prepare step settles no answer'),
										syncLabel: () =>
											Effect.die('the prepare step sets no label'),
									}),
									Layer.succeed(ReplyFindService, {
										find: () => Effect.die('the prepare step finds no batch'),
										readPending: readPendingSpy,
									})
								)
							),
							Effect.provide(fixture.publisherLayer),
							Effect.provide(
								fixture.envLayer(
									converse
										? {
												GITHUB_EVENT_NAME: 'schedule',
												MNG_REVIEW_TRIGGER: 'converse',
												MNG_REVIEW_TARGET_PR: '17',
												MNG_REVIEW_TARGET_BASE: fixture.base,
												MNG_REVIEW_TARGET_HEAD: fixture.head,
											}
										: {}
								)
							)
						)
						expect(readPriorSpy).toHaveBeenCalledOnce()
						expect(
							converse ? readPendingSpy : collectSpy
						).toHaveBeenCalledOnce()
						expect(seen).toEqual([riskEnabled, riskEnabled])
					})
			)
})

type StepFixture = ReturnType<typeof stepFixture>

/** Run the real prepare handler and read the payload handed to the review step. */
function prepare(
	fixture: StepFixture,
	env: Readonly<Record<string, string>> = {},
	rulesLayer: Layer.Layer<RulesService> = fixture.rulesLayer
) {
	return Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		yield* fs.writeFileString(fixture.paths.output, '')
		yield* runPrepareStep.pipe(
			Effect.provide(PrepareRunServiceLive.pipe(Layer.provide(rulesLayer))),
			Effect.provide(fixture.publisherLayer),
			Effect.provide(fixture.envLayer(env))
		)
		const prepared = yield* parsePreparedRun(
			yield* fs.readFileString(fixture.paths.prepared)
		)
		expect(yield* fs.readFileString(fixture.paths.output)).toBe(
			`ready=${prepared.status === 'ready'}\n`
		)
		return prepared
	})
}

/** Changes the event independently of the live pull request read. */
function writeEvent(fixture: StepFixture, action: string, pull: PullRequest) {
	fixture.repo.write(
		'event.json',
		JSON.stringify({
			...fixture.event,
			action,
			pull_request: {
				...pull,
				head: { ...fixture.event.pull_request.head, ...pull.head },
			},
		})
	)
}

layer(FileSystemLayer)('prepare live pull request gate', test => {
	for (const scenario of [
		'closed',
		'different head',
		'different base',
		'live draft',
		'live skip label',
		'removed skip label',
		'no longer draft',
		'removed override',
	] as const)
		test.effect(`skips ${scenario} before reading summaries or threads`, () =>
			Effect.gen(function* () {
				const fixture = stepFixture()
				const pull = fixture.api.command.pullRequest
				const [skipLabel] = fixture.rules.config.skip.labels
				const [override] = fixture.rules.config.labels.always_review
				const withLabel = (label: string) => [...pull.labels, { name: label }]
				const draftReason = 'draft pull request (skip.drafts)'
				const labelReason = `label ${skipLabel} is in skip.labels`
				const scenarios = {
					closed: {
						live: { state: 'closed' },
						stale: true,
						reason: 'the pull request closed before the review',
					},
					'different head': {
						live: { head: { ...pull.head, sha: 'd'.repeat(40) } },
						stale: true,
						reason:
							'the pull request has a newer commit, which its own run reviews',
					},
					'different base': {
						live: { base: { ...pull.base, ref: 'develop' } },
						stale: true,
						reason:
							'the pull request moved to another base branch, which its own run reviews',
					},
					'live draft': { live: { draft: true }, reason: draftReason },
					'live skip label': {
						live: { labels: withLabel(skipLabel) },
						reason: labelReason,
					},
					'removed skip label': {
						event: { labels: withLabel(skipLabel) },
						reason: labelReason,
					},
					'no longer draft': { event: { draft: true }, reason: draftReason },
					'removed override': {
						event: { draft: true, labels: withLabel(override) },
						live: { draft: true },
						reason: draftReason,
					},
				} as const satisfies Record<typeof scenario, LiveGateCase>
				const selected: LiveGateCase = scenarios[scenario]
				fixture.api.command.pullRequest = { ...pull, ...selected.live }
				writeEvent(fixture, 'synchronize', { ...pull, ...selected.event })
				expect(yield* prepare(fixture)).toMatchObject({
					status: 'skipped',
					reason: selected.reason,
				})
				expect(fixture.api.reads).toEqual(['getPullRequest:17'])
				expect(fixture.api.commentReads).toEqual([])
				expect(fixture.api.reviewReads).toEqual([])
				expect(fixture.api.threadReads).toEqual([])
				expect(fixture.loads).toEqual(selected.stale ? [] : [fixture.base])
			})
		)
})

interface LiveGateCase {
	readonly event?: Partial<PullRequest>
	readonly live?: Partial<PullRequest>
	readonly stale?: true
	readonly reason: string
}

layer(FileSystemLayer)('prepare run limit after retargeting', test => {
	test.effect(
		'a synchronize event prepares the new base after the old base reached the cap',
		() =>
			Effect.gen(function* () {
				const fixture = stepFixture()
				const pull = fixture.api.command.pullRequest
				const retargeted = { ...pull, base: { ...pull.base, ref: 'develop' } }
				fixture.api.command.pullRequest = retargeted
				writeEvent(fixture, 'synchronize', retargeted)
				const runs = fixture.rules.config.limits.max_runs_per_pr
				fixture.api.comments.push(
					appSummary(
						{
							...SUMMARY_MARKER,
							runs,
							base: 'main',
							head: fixture.head,
							finished: true,
						},
						{
							author: { __typename: 'Bot', login: 'github-actions' },
						}
					)
				)
				expect(yield* prepare(fixture)).toMatchObject({
					status: 'ready',
					event: { action: 'synchronize', pr: { target: 'develop' } },
					prior: { runs, base: 'main', head: fixture.head },
				})
				expect(fixture.loads).toEqual([fixture.base])
			})
	)
})

type ReviewCompletion = 'finished' | 'failed' | 'unfinished'

interface PublishReviewOptions {
	readonly command?: true
	readonly statusWritten?: boolean
	readonly summaryBug?: true
	readonly publisher?: StepFixture['publishRunLayer']
	readonly omitDigest?: boolean
	readonly unreadable?: boolean
}

/** Publishes a review through the action and returns the marker GitHub would serve on the next run. */
const publishReview = Effect.fn('test.publishReview')(function* (
	fixture: StepFixture,
	completion: ReviewCompletion,
	runId: string,
	options: PublishReviewOptions = {}
) {
	const fs = yield* FileSystem.FileSystem
	const report = {
		...fixture.report,
		bugs: options.summaryBug
			? fixture.report.bugs
					.filter(bug => bug.placement === 'inline')
					.map(bug => ({ ...bug, path: 'src/elsewhere.ts' }))
			: [],
		nits: [],
		rejected: [],
		blocking: false,
		agents: fixture.report.agents
			.filter(agent => agent.status === 'ok')
			.map(agent =>
				completion === 'failed'
					? { ...agent, error: 'one review unit failed' }
					: completion === 'unfinished'
						? { ...agent, status: 'failed' as const, error: 'finder failed' }
						: agent
			),
	}
	yield* fs.writeFileString(
		fixture.paths.outcome,
		JSON.stringify({
			...fixture.file,
			binding: {
				...fixture.file.binding,
				runId,
				trigger: options.command ? 'command' : 'push',
			},
			report,
		})
	)
	yield* fs.writeFileString(
		fixture.paths.result,
		JSON.stringify({ version: 1 })
	)
	const finished = completion !== 'unfinished' && !options.unreadable
	yield* runPublishStep.pipe(
		Effect.provide(options.publisher ?? fixture.publishRunLayer),
		Effect.provide(
			fixture.envLayer({
				GITHUB_RUN_ID: runId,
				MNG_REVIEW_DEFAULT_BRANCH: 'main',
				...(options.command
					? {
							MNG_REVIEW_TRIGGER: 'command',
							MNG_REVIEW_TARGET_PR: '17',
							MNG_REVIEW_TARGET_BASE: fixture.base,
							MNG_REVIEW_TARGET_BASE_REF: 'main',
							MNG_REVIEW_TARGET_HEAD: fixture.head,
						}
					: {}),
			})
		)
	)
	expect(
		JSON.parse(yield* fs.readFileString(fixture.paths.result))
	).toMatchObject({
		publish: {
			status: 'published',
			result: { finished },
			checks: { status: options.statusWritten ?? true },
		},
	})
	const marker = [...fixture.api.comments, ...fixture.api.reviews]
		.map(entry => parseSummaryMarker(entry.body))
		.findLast(entry => entry !== undefined)
	expect(marker).toMatchObject({ finished })
	if (options.unreadable) {
		expect(marker).not.toHaveProperty('head')
		expect(marker).not.toHaveProperty('base')
	} else
		expect(marker).toMatchObject({
			head: fixture.head,
			base: fixture.api.command.pullRequest.base.ref,
		})
	if (options.command || options.omitDigest || options.unreadable)
		expect(marker).not.toHaveProperty('digest')
	else expect(marker?.digest).toMatch(/^[0-9a-f]{16}$/u)
	expect(marker?.failed).toBe(completion === 'failed' ? true : undefined)
	return marker
})

layer(FileSystemLayer, { excludeTestServices: true })(
	'prepare after publishing a real summary marker',
	test => {
		for (const scenario of [
			'unchanged',
			'rule change',
			'new commit',
			'new base branch',
			'failed review',
			'unfinished review',
			're-run',
			'command',
			'became ready',
			'reply waiting',
			'edited',
			'new engine',
		] as const)
			test.effect(`a new run after ${scenario}`, () =>
				Effect.gen(function* () {
					const fixture = stepFixture()
					const start = fixture.api.command.pullRequest
					const original =
						scenario === 'became ready'
							? {
									...start,
									draft: true,
									labels: [
										...start.labels,
										...fixture.rules.config.labels.always_review.map(name => ({
											name,
										})),
									],
								}
							: start
					fixture.api.command.pullRequest = original
					writeEvent(fixture, 'synchronize', original)
					const finished = yield* publishReview(
						fixture,
						'finished',
						fixture.environment.GITHUB_RUN_ID,
						{ omitDigest: scenario === 'became ready' }
					)
					const marker =
						scenario === 'failed review'
							? yield* publishReview(fixture, 'failed', '124')
							: scenario === 'unfinished review'
								? yield* publishReview(fixture, 'unfinished', '124')
								: finished
					expect(marker?.digest).toBe(finished?.digest)
					const head =
						scenario === 'new commit'
							? fixture.repo.git(
									'commit-tree',
									'HEAD^{tree}',
									'-p',
									fixture.head,
									'-m',
									'new head'
								)
							: fixture.head
					const pull = {
						...original,
						draft: false,
						base: {
							...original.base,
							ref:
								scenario === 'new base branch' ? 'develop' : original.base.ref,
						},
						head: { ...original.head, sha: head },
						labels: [...original.labels, { name: 'ready' }],
					}
					fixture.api.command.pullRequest = pull
					writeEvent(
						fixture,
						scenario === 'became ready'
							? 'ready_for_review'
							: scenario === 'edited'
								? 'edited'
								: 'labeled',
						pull
					)
					if (scenario === 'reply waiting')
						fixture.api.threads.push(pendingReviewThread())
					const env: Readonly<Record<string, string>> = {
						GITHUB_RUN_ID: '125',
						...(scenario === 're-run' ? { GITHUB_RUN_ATTEMPT: '2' } : {}),
						...(scenario === 'new engine'
							? { MNG_REVIEW_ENGINE_COMMIT: 'd'.repeat(40) }
							: {}),
						...(scenario === 'command'
							? {
									GITHUB_EVENT_NAME: 'issue_comment',
									MNG_REVIEW_TRIGGER: 'command',
									MNG_REVIEW_TARGET_PR: '17',
									MNG_REVIEW_TARGET_BASE: fixture.base,
									MNG_REVIEW_TARGET_BASE_REF: pull.base.ref,
									MNG_REVIEW_TARGET_HEAD: head,
								}
							: {}),
					}
					const rulesLayer =
						scenario === 'rule change'
							? Layer.succeed(RulesService, {
									load: () =>
										Effect.succeed({
											...fixture.rules,
											context: 'New repository instructions.',
										}),
								})
							: fixture.rulesLayer
					const prepared = yield* prepare(fixture, env, rulesLayer)
					if (scenario === 'unchanged') {
						expect(prepared).toMatchObject({
							status: 'skipped',
							reason:
								'this commit was already reviewed against the same base with the same rules and engine; a command or a re-run reviews it again',
						})
						return
					}
					expect(prepared).toMatchObject({
						status: 'ready',
						event: {
							headSha: head,
							pr: {
								target: pull.base.ref,
								draft: false,
								trigger: scenario === 'command' ? 'manual' : 'auto',
							},
						},
						prior: { head: fixture.head, base: 'main' },
						...(scenario === 'reply waiting'
							? { replies: [pendingReply()] }
							: {}),
					})
				})
			)
	}
)

layer(FileSystemLayer, { excludeTestServices: true })(
	'prepare verifies the published review',
	test => {
		for (const scenario of [
			'failed write',
			'failed read',
			'open bug with success',
		] as const)
			test.effect(`reviews again after a ${scenario}`, () =>
				Effect.gen(function* () {
					const fixture = stepFixture()
					const unavailable = new GitHubApiError({
						operation: 'commit status',
						reason: 'unavailable',
						status: 503,
					})
					if (scenario === 'failed write')
						fixture.statusFailures.write.push(unavailable)
					yield* publishReview(
						fixture,
						'finished',
						fixture.environment.GITHUB_RUN_ID,
						{
							statusWritten: scenario !== 'failed write',
						}
					)
					if (scenario === 'failed write')
						expect(fixture.status.seeded.has(fixture.head)).toBe(false)
					else
						expect(fixture.status.seeded.get(fixture.head)?.state).toBe(
							'success'
						)
					if (scenario === 'failed read')
						fixture.statusFailures.read.push(unavailable)
					if (scenario === 'open bug with success')
						fixture.api.threads.push(reviewThread())
					writeEvent(fixture, 'labeled', fixture.api.command.pullRequest)
					const reads = fixture.status.heads.length
					expect(yield* prepare(fixture)).toMatchObject({
						status: 'ready',
						prior: { head: fixture.head, base: 'main' },
					})
					expect(fixture.status.heads.slice(reads)).toEqual([fixture.head])
					expect(fixture.statusFailures.read).toEqual([])
				})
			)

		test.effect(
			'a full command clears the previous digest and the next label reviews',
			() =>
				Effect.gen(function* () {
					const fixture = stepFixture()
					const first = yield* publishReview(
						fixture,
						'finished',
						fixture.environment.GITHUB_RUN_ID
					)
					const command = yield* publishReview(fixture, 'finished', '124', {
						command: true,
					})
					expect(command?.runs).toBe((first?.runs ?? 0) + 1)
					expect(fixture.status.seeded.get(fixture.head)?.state).toBe('success')
					writeEvent(fixture, 'labeled', fixture.api.command.pullRequest)
					expect(yield* prepare(fixture)).toMatchObject({
						status: 'ready',
						prior: { head: fixture.head, base: 'main', runs: command?.runs },
					})
				})
		)

		for (const [action, liveState] of [
			['ready_for_review', { draft: true }],
			['reopened', { state: 'closed' }],
		] as const)
			test.effect(
				`${action} reviews after the pull request was a draft or closed at publish time`,
				() =>
					Effect.gen(function* () {
						const fixture = stepFixture(undefined, true)
						const pull = fixture.api.command.pullRequest
						writeEvent(fixture, 'synchronize', pull)
						expect(yield* prepare(fixture)).toMatchObject({ status: 'ready' })
						fixture.api.command.pullRequest = { ...pull, ...liveState }
						yield* publishReview(
							fixture,
							'finished',
							fixture.environment.GITHUB_RUN_ID,
							{ omitDigest: true }
						)
						expect(fixture.api.reviews[0]?.state).toBe('COMMENTED')
						expect(fixture.status.seeded.get(fixture.head)?.state).toBe(
							'success'
						)
						fixture.api.command.pullRequest = pull
						writeEvent(fixture, 'labeled', pull)
						expect(yield* prepare(fixture)).toMatchObject({
							status: 'ready',
							event: { action: 'labeled', pr: { draft: false } },
							prior: { head: fixture.head, base: 'main' },
						})
						writeEvent(fixture, action, pull)
						expect(yield* prepare(fixture)).toMatchObject({
							status: 'ready',
							event: { action, pr: { draft: false } },
						})
					})
			)

		for (const draftAtWrite of [true, false])
			test.effect(
				`a transition to ${draftAtWrite ? 'draft' : 'open'} uses the state read when writing the summary`,
				() =>
					Effect.gen(function* () {
						const fixture = stepFixture(undefined, true)
						const pull = fixture.api.command.pullRequest
						const draft = { ...pull, draft: true }
						writeEvent(fixture, 'synchronize', pull)
						fixture.api.pullRequestSnapshots.push(draftAtWrite ? pull : draft)
						fixture.api.command.pullRequest = draftAtWrite ? draft : pull
						yield* publishReview(
							fixture,
							'finished',
							fixture.environment.GITHUB_RUN_ID,
							{ omitDigest: draftAtWrite }
						)
						expect(fixture.api.pullRequestSnapshots).toEqual([])
						if (draftAtWrite)
							expect(fixture.api.reviews[0]?.state).toBe('COMMENTED')
						expect(fixture.status.seeded.get(fixture.head)?.state).toBe(
							'success'
						)
						fixture.api.command.pullRequest = pull
						writeEvent(fixture, 'labeled', pull)
						expect(yield* prepare(fixture)).toMatchObject({
							status: draftAtWrite ? 'ready' : 'skipped',
							event: { action: 'labeled' },
						})
					})
			)

		for (const unavailable of ['failed', 'incomplete'] as const)
			test.effect(
				`a ${unavailable} thread read cannot confirm a green status`,
				() =>
					Effect.gen(function* () {
						const fixture = stepFixture()
						yield* publishReview(
							fixture,
							'finished',
							fixture.environment.GITHUB_RUN_ID
						)
						expect(fixture.status.seeded.get(fixture.head)?.state).toBe(
							'success'
						)
						if (unavailable === 'failed') {
							fixture.api.threads.push(reviewThread())
							fixture.api.failures.listThreads.push(
								undefined,
								new GitHubApiError({
									operation: 'list threads',
									reason: 'unavailable',
									status: 503,
								})
							)
						} else fixture.api.nullNodes.threads = 1
						const before = fixture.api.threadReads.length
						writeEvent(fixture, 'labeled', fixture.api.command.pullRequest)
						expect(yield* prepare(fixture)).toMatchObject({ status: 'ready' })
						expect(fixture.api.threadReads.slice(before)).toEqual([17, 17])
						expect(fixture.api.failures.listThreads).toEqual([])
					})
			)

		test.effect(
			'publishing with an unreadable pull request records no digest and a later label reviews',
			() =>
				Effect.gen(function* () {
					const fixture = stepFixture()
					fixture.api.failures.getPullRequest.push(
						new GitHubApiError({
							operation: 'read pull request',
							reason: 'unavailable',
							status: 503,
						})
					)
					yield* publishReview(
						fixture,
						'finished',
						fixture.environment.GITHUB_RUN_ID,
						{ unreadable: true }
					)
					expect(fixture.api.failures.getPullRequest).toEqual([])
					writeEvent(fixture, 'labeled', fixture.api.command.pullRequest)
					expect(yield* prepare(fixture)).toMatchObject({
						status: 'ready',
						event: { action: 'labeled' },
					})
				})
		)

		test.effect(
			'reviews again when an older success outlasts a failed status write for a summary bug',
			() =>
				Effect.gen(function* () {
					const fixture = stepFixture()
					yield* publishReview(
						fixture,
						'finished',
						fixture.environment.GITHUB_RUN_ID
					)
					expect(fixture.status.seeded.get(fixture.head)?.state).toBe('success')
					fixture.statusFailures.write.push(
						new GitHubApiError({
							operation: 'set status',
							reason: 'unavailable',
							status: 503,
						})
					)
					const marker = yield* publishReview(fixture, 'finished', '124', {
						statusWritten: false,
						summaryBug: true,
					})
					expect(marker?.unthreadedBugs).toBe(1)
					expect(fixture.api.threads).toEqual([])
					expect(fixture.status.statuses.at(-1)?.state).toBe('failure')
					expect(fixture.status.seeded.get(fixture.head)?.state).toBe('success')
					writeEvent(fixture, 'labeled', fixture.api.command.pullRequest)
					expect(yield* prepare(fixture)).toMatchObject({
						status: 'ready',
						prior: { unthreadedBugs: 1 },
					})
				})
		)

		test.effect(
			'reviews again when a green status has a recorded owner wait',
			() =>
				Effect.gen(function* () {
					const fixture = stepFixture()
					const marker = yield* publishReview(
						fixture,
						'finished',
						fixture.environment.GITHUB_RUN_ID
					)
					const waiting = ['owner-thread']
					fixture.api.reviewSnapshots.push([
						summaryReview({
							...SUMMARY_MARKER,
							...marker,
							needsOwner: waiting,
						}),
					])
					expect(fixture.status.seeded.get(fixture.head)?.state).toBe('success')
					writeEvent(fixture, 'labeled', fixture.api.command.pullRequest)
					expect(yield* prepare(fixture)).toMatchObject({
						status: 'ready',
						prior: { waiting },
					})
				})
		)

		test.effect(
			'an incomplete list can hide the newest summary and cannot prove a repeated review',
			() =>
				Effect.gen(function* () {
					const fixture = stepFixture()
					const first = yield* publishReview(
						fixture,
						'finished',
						fixture.environment.GITHUB_RUN_ID
					)
					fixture.statusFailures.write.push(
						new GitHubApiError({
							operation: 'set status',
							reason: 'unavailable',
							status: 503,
						})
					)
					const latest = yield* publishReview(fixture, 'finished', '124', {
						statusWritten: false,
						summaryBug: true,
					})
					expect(latest?.unthreadedBugs).toBe(1)
					expect(latest?.digest).toBe(first?.digest)
					expect(fixture.status.seeded.get(fixture.head)?.state).toBe('success')
					fixture.api.reviewSnapshots.push([
						summaryReview({ ...SUMMARY_MARKER, ...first }),
					])
					fixture.api.nullNodes.queued.reviews.push(1)
					writeEvent(fixture, 'labeled', fixture.api.command.pullRequest)
					const reads = fixture.status.heads.length
					expect(yield* prepare(fixture)).toMatchObject({
						status: 'ready',
						prior: { runs: 1, head: fixture.head },
					})
					expect(fixture.api.nullNodes.queued.reviews).toEqual([])
					expect(fixture.status.heads).toHaveLength(reads)
				})
		)

		test.effect(
			'reviews again and replaces pending after the base branch was allowed',
			() =>
				Effect.gen(function* () {
					const fixture = stepFixture()
					const original = fixture.api.command.pullRequest
					const base = 'develop'
					const pull = { ...original, base: { ...original.base, ref: base } }
					fixture.api.command.pullRequest = pull
					writeEvent(fixture, 'synchronize', pull)
					const first = yield* publishReview(
						fixture,
						'finished',
						fixture.environment.GITHUB_RUN_ID
					)
					expect(fixture.status.seeded.get(fixture.head)?.state).toBe('pending')
					const rules = Layer.succeed(RulesService, {
						load: source =>
							Effect.succeed(
								source === 'refs/remotes/origin/main'
									? {
											...fixture.rules,
											config: {
												...fixture.rules.config,
												verdict: {
													...fixture.rules.config.verdict,
													status_branches: [base],
												},
											},
										}
									: fixture.rules
							),
					})
					writeEvent(fixture, 'labeled', pull)
					expect(yield* prepare(fixture, {}, rules)).toMatchObject({
						status: 'ready',
						prior: { head: fixture.head, base },
					})
					const next = yield* publishReview(fixture, 'finished', '124', {
						publisher: fixture.publishWithRules(rules),
					})
					expect(next?.digest).toBe(first?.digest)
					expect(fixture.status.seeded.get(fixture.head)?.state).toBe('success')
				})
		)

		test.effect(
			'both queued reviews publish when the first consumes the final prepare slot',
			() =>
				Effect.gen(function* () {
					const fixture = stepFixture()
					const limit = fixture.rules.config.limits.max_runs_per_pr
					fixture.api.comments.push(
						appSummary(
							{
								...SUMMARY_MARKER,
								head: fixture.base,
								base: 'main',
								finished: true,
								runs: limit - 1,
							},
							{ author: { __typename: 'Bot', login: 'github-actions' } }
						)
					)
					writeEvent(fixture, 'synchronize', fixture.api.command.pullRequest)
					const firstId = fixture.environment.GITHUB_RUN_ID
					const secondId = '124'
					for (const runId of [firstId, secondId])
						expect(
							yield* prepare(fixture, { GITHUB_RUN_ID: runId })
						).toMatchObject({
							status: 'ready',
							prior: { head: fixture.base, runs: limit - 1 },
						})
					const first = yield* publishReview(fixture, 'finished', firstId)
					expect(first?.runs).toBe(limit)
					const second = yield* publishReview(fixture, 'finished', secondId)
					expect(second?.runs).toBe(limit + 1)
					expect(fixture.status.statuses.map(status => status.sha)).toEqual([
						fixture.head,
						fixture.head,
					])
				})
		)
	}
)

layer(FileSystemLayer, { excludeTestServices: true })(
	'prepare checks the current standing',
	test => {
		test.effect(
			'reviews after an older failure outlasts a clean review whose success write failed',
			() =>
				Effect.gen(function* () {
					const fixture = stepFixture()
					const blocked = yield* publishReview(
						fixture,
						'finished',
						fixture.environment.GITHUB_RUN_ID,
						{ summaryBug: true }
					)
					expect(blocked?.unthreadedBugs).toBe(1)
					expect(fixture.status.seeded.get(fixture.head)?.state).toBe('failure')
					fixture.statusFailures.write.push(
						new GitHubApiError({
							operation: 'set status',
							reason: 'unavailable',
							status: 503,
						})
					)
					const clean = yield* publishReview(fixture, 'finished', '124', {
						statusWritten: false,
					})
					expect(clean).not.toHaveProperty('unthreadedBugs')
					expect(clean?.digest).toBe(blocked?.digest)
					expect(fixture.status.statuses.at(-1)?.state).toBe('success')
					expect(fixture.status.seeded.get(fixture.head)?.state).toBe('failure')
					writeEvent(fixture, 'labeled', fixture.api.command.pullRequest)
					expect(yield* prepare(fixture)).toMatchObject({ status: 'ready' })
				})
		)

		test.effect(
			'reviews after a person resolves the last bug thread under a failure status',
			() =>
				Effect.gen(function* () {
					const fixture = stepFixture()
					const thread = reviewThread()
					fixture.api.threads.push(thread)
					const published = yield* publishReview(
						fixture,
						'finished',
						fixture.environment.GITHUB_RUN_ID
					)
					expect(published).not.toHaveProperty('unthreadedBugs')
					expect(fixture.status.seeded.get(fixture.head)?.state).toBe('failure')
					fixture.api.threads.splice(0, 1, { ...thread, isResolved: true })
					writeEvent(fixture, 'labeled', fixture.api.command.pullRequest)
					expect(yield* prepare(fixture)).toMatchObject({ status: 'ready' })
				})
		)

		test.effect(
			'reviews a label after the newest owned approval was dismissed',
			() =>
				Effect.gen(function* () {
					const fixture = stepFixture(undefined, true)
					yield* publishReview(
						fixture,
						'finished',
						fixture.environment.GITHUB_RUN_ID
					)
					const [approved] = fixture.api.reviews
					expect(approved?.state).toBe('APPROVED')
					expect(fixture.status.seeded.get(fixture.head)?.state).toBe('success')
					writeEvent(fixture, 'labeled', fixture.api.command.pullRequest)
					expect(yield* prepare(fixture)).toMatchObject({ status: 'skipped' })
					if (approved)
						fixture.api.reviews.splice(0, 1, {
							...approved,
							state: 'DISMISSED',
						})
					expect(yield* prepare(fixture)).toMatchObject({ status: 'ready' })
				})
		)

		test.effect(
			'reviews despite success when another base branch accepted the bug',
			() =>
				Effect.gen(function* () {
					const fixture = stepFixture()
					yield* publishReview(
						fixture,
						'finished',
						fixture.environment.GITHUB_RUN_ID
					)
					expect(fixture.status.seeded.get(fixture.head)?.state).toBe('success')
					fixture.api.threads.push(
						botClosedReviewThread({
							latest: {
								nodes: [
									threadReply({
										body: toMarkerComment('reply', {
											v: SUMMARY_MARKER.v,
											action: 'accepted',
											commit: fixture.head,
											base: 'develop',
										}),
									}),
								],
							},
						})
					)
					writeEvent(fixture, 'labeled', fixture.api.command.pullRequest)
					expect(yield* prepare(fixture)).toMatchObject({
						status: 'ready',
						event: { pr: { target: 'main' } },
					})
				})
		)

		test.effect(
			'the first app review does not reuse a completed github-actions review',
			() =>
				Effect.gen(function* () {
					const fixture = stepFixture(undefined, true)
					const marker = yield* publishReview(
						fixture,
						'finished',
						fixture.environment.GITHUB_RUN_ID
					)
					const success = fixture.status.seeded.get(fixture.head)
					expect(success?.state).toBe('success')
					fixture.api.reviews.splice(
						0,
						fixture.api.reviews.length,
						summaryReview(marker)
					)
					if (success)
						fixture.status.seeded.set(fixture.head, {
							...success,
							creator: {
								login: GITHUB_ACTIONS_IDENTITY.restLogin,
								type: 'Bot',
							},
						})
					const reads = fixture.status.heads.length
					writeEvent(fixture, 'labeled', fixture.api.command.pullRequest)
					expect(yield* prepare(fixture)).toMatchObject({
						status: 'ready',
						prior: { head: fixture.head, base: 'main', runs: 1 },
					})
					expect(fixture.status.heads).toHaveLength(reads)
				})
		)

		test.effect(
			'a matching digest and success do not skip a rating-enabled review',
			() =>
				Effect.gen(function* () {
					const fixture = stepFixture(
						undefined,
						false,
						false,
						undefined,
						undefined,
						undefined,
						true
					)
					yield* publishReview(
						fixture,
						'finished',
						fixture.environment.GITHUB_RUN_ID
					)
					expect(fixture.status.seeded.get(fixture.head)?.state).toBe('success')
					const reads = fixture.status.heads.length
					writeEvent(fixture, 'labeled', fixture.api.command.pullRequest)
					expect(yield* prepare(fixture)).toMatchObject({
						status: 'ready',
						prior: { head: fixture.head, base: 'main' },
					})
					expect(fixture.status.heads).toHaveLength(reads)
				})
		)
	}
)
