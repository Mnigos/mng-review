import { join } from 'node:path'
import type { ReviewConfig } from '@mng-review/domain'
import { RulesService } from '@mng-review/engine'
import {
	GITHUB_ACTIONS_IDENTITY,
	type GitHubApiError,
	GitHubReadConfigLive,
	GitHubWriteConfigLive,
	PublishServiceLive,
	ReplyFindServiceLive,
	ReplyPublishServiceLive,
	STATUS_CONTEXT,
	StatusReportServiceLive,
	SummaryReviewServiceLive,
	ThreadReplyServiceLive,
	ThreadResolutionServiceLive,
	toBotIdentity,
} from '@mng-review/github'
import { ConfigProvider, Effect, Layer } from 'effect'
// oxlint-disable-next-line no-restricted-imports -- The test brief requires these existing unexported GitHub fixtures.
import { githubApiFake } from '../../../../../packages/github/src/shared/mocks/github-api-fake.helper'
// oxlint-disable-next-line no-restricted-imports -- The test brief requires these existing unexported GitHub fixtures.
import { githubStatusFake } from '../../../../../packages/github/src/shared/mocks/github-status-fake.helper'
import { PublishRunServiceLive } from '../../application/publish-run.service'
import type { RiskRunService } from '../../application/risk-run.service'
import { createRepo, gitLayer } from './git-test.helper'
import {
	BINDING_ENV,
	outcomeFile,
	boundReviewReport,
} from './outcome-file.helper'
import { eventPayload } from './pull-request-event.helper'
import { RULES } from './review-report.helper'
import { RiskRunOffLayer } from './risk-run.helper'

/** Local repository and runner files with recording GitHub boundaries and no HTTP layer. */
export function stepFixture(
	previous: readonly string[] = RULES.config.identity.previous,
	appMode = false,
	readOnly = false,
	allow: readonly string[] = RULES.config.commands.allow,
	disputes: ReviewConfig['disputes'] = RULES.config.disputes,
	riskLayer: Layer.Layer<RiskRunService> = RiskRunOffLayer,
	riskEnabled = false
) {
	const repo = createRepo()
	repo.write('src/items/store.ts', 'first\nold value\nlast\n')
	const base = repo.commit()
	repo.write('src/items/store.ts', 'first\nnew value\nlast\n')
	const head = repo.commit()
	const payload = eventPayload()
	const event = {
		...payload,
		pull_request: {
			...payload.pull_request,
			base: { ...payload.pull_request.base, sha: base },
			head: { ...payload.pull_request.head, sha: head },
		},
	}
	repo.write('event.json', JSON.stringify(event))
	const paths = {
		prepared: join(repo.root, 'prepared.json'),
		outcome: join(repo.root, 'outcome.json'),
		result: join(repo.root, 'result.json'),
		summary: join(repo.root, 'summary.md'),
		output: join(repo.root, 'output.txt'),
	} as const
	const environment = {
		GITHUB_EVENT_NAME: 'pull_request_target',
		GITHUB_EVENT_PATH: join(repo.root, 'event.json'),
		GITHUB_REPOSITORY: BINDING_ENV.repository,
		GITHUB_RUN_ID: BINDING_ENV.runId,
		GITHUB_RUN_ATTEMPT: BINDING_ENV.runAttempt,
		MNG_REVIEW_ENGINE_COMMIT: BINDING_ENV.engineCommit,
		MNG_REVIEW_PREPARED_PATH: paths.prepared,
		MNG_REVIEW_OUTCOME_PATH: paths.outcome,
		MNG_REVIEW_RESULT_PATH: paths.result,
		GITHUB_STEP_SUMMARY: paths.summary,
		GITHUB_OUTPUT: paths.output,
	} as const
	const envLayer = (overrides: Readonly<Record<string, string>> = {}) =>
		ConfigProvider.layer(
			ConfigProvider.fromEnvRecord({ ...environment, ...overrides })
		)
	const file = outcomeFile()
	const sourceReport = boundReviewReport()
	const report = {
		...sourceReport,
		planReport: {
			...sourceReport.planReport,
			change: {
				...sourceReport.planReport.change,
				base: { ref: 'main', commit: base },
				head: { ref: 'HEAD', commit: head },
				mergeBase: base,
			},
		},
	}
	const boundFile = {
		...file,
		report,
		binding: { ...file.binding, baseSha: base, headSha: head },
	}
	const rules = {
		...RULES,
		source: base,
		config: {
			...RULES.config,
			identity: { previous },
			commands: { ...RULES.config.commands, allow },
			disputes,
			risk: { ...RULES.config.risk, enabled: riskEnabled },
		},
	}
	const loads: (string | undefined)[] = []
	const load = (source: string | undefined) =>
		Effect.sync(() => {
			loads.push(source)
			return rules
		})
	const rulesLayer = Layer.succeed(RulesService, { load })
	const identity = appMode
		? toBotIdentity('mng-review')
		: GITHUB_ACTIONS_IDENTITY
	const api = githubApiFake(identity)
	const pull = api.command.pullRequest
	api.command.pullRequest = {
		...pull,
		base: { ...pull.base, sha: base },
		head: { ...pull.head, sha: head },
	}
	const statusFailures = {
		read: [] as GitHubApiError[],
		write: [] as GitHubApiError[],
	}
	const status: ReturnType<typeof githubStatusFake> = githubStatusFake({
		getStatus: sha =>
			Effect.gen(function* () {
				const failure = statusFailures.read.shift()
				if (failure) return yield* failure
				return status.seeded.get(sha)
			}),
		setStatus: input =>
			Effect.gen(function* () {
				const failure = statusFailures.write.shift()
				if (failure) return yield* failure
				status.seeded.set(input.sha, {
					id: status.statuses.length,
					state: input.state,
					description: input.description,
					context: STATUS_CONTEXT,
					creator: { login: identity.restLogin, type: 'Bot' },
				})
				return undefined
			}),
	})
	const publisherLayer = Layer.mergeAll(
		PublishServiceLive,
		ThreadReplyServiceLive,
		ReplyPublishServiceLive.pipe(Layer.provide(status.layer)),
		ReplyFindServiceLive.pipe(Layer.provide(status.layer))
	).pipe(
		Layer.provideMerge(SummaryReviewServiceLive),
		Layer.provideMerge(
			Layer.mergeAll(
				api.api,
				status.layer,
				ThreadResolutionServiceLive.pipe(Layer.provide(api.api)),
				(readOnly ? GitHubReadConfigLive : GitHubWriteConfigLive).pipe(
					Layer.provide(
						envLayer(
							appMode
								? {
										GITHUB_TOKEN: readOnly ? 'job-fixture' : '',
										MNG_REVIEW_APP_SLUG: 'mng-review',
										MNG_REVIEW_APP_TOKEN: 'app-fixture',
										MNG_REVIEW_MINTED_APP_SLUG: 'mng-review',
									}
								: { GITHUB_TOKEN: 'fixture-token' }
						)
					)
				),
				gitLayer(repo.root)
			)
		)
	)
	const publishWithRules = (rulesSource: Layer.Layer<RulesService>) =>
		PublishRunServiceLive.pipe(
			Layer.provide(
				Layer.mergeAll(
					publisherLayer,
					StatusReportServiceLive.pipe(
						Layer.provide(Layer.merge(status.layer, api.api))
					),
					rulesSource,
					riskLayer
				)
			),
			Layer.merge(api.api)
		)
	return {
		repo,
		base,
		head,
		event,
		paths,
		environment,
		envLayer,
		file: boundFile,
		report,
		rules,
		rulesLayer,
		loads,
		api,
		status,
		statusFailures,
		publisherLayer,
		publishRunLayer: publishWithRules(rulesLayer),
		publishWithRules,
	}
}
