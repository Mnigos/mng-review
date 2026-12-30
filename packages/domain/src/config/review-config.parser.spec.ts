import { layer } from '@effect/vitest'
import { Effect, Layer } from 'effect'
import { ConfigError } from './config.errors'
import { CONFIG_PATH, DEFAULT_PRESET } from './review-config.constants'
import { parseReviewConfig } from './review-config.parser'
import type { ReviewConfig } from './review-config.schema'

/** Literal review.yml contract from docs/spec.md, independent of the implementation preset. */
const SPEC_DEFAULTS = {
	extends: 'mng:default',
	features: { reviewer: 'always', agents: 'always', verdict: 'always' },
	depth: 'auto',
	risk_paths: [],
	comments: { min_severity: 'medium', max_nits: 5, summary: true },
	limits: {
		max_runs_per_pr: 10,
		max_file_kb: 300,
		tokens_per_run: 2_000_000,
		tokens_by_depth: DEFAULT_PRESET.limits.tokens_by_depth,
		tokens_per_pr: 5_000_000,
		concurrency: 4,
	},
	skip: {
		drafts: true,
		forks: true,
		authors: ['dependabot[bot]', 'renovate[bot]'],
		labels: ['skip-review'],
		targets: [],
		paths: [],
	},
	labels: {
		always_review: ['review'],
		depth: { quick: 'mng-review-quick', deep: 'mng-review-deep' },
	},
	commands: DEFAULT_PRESET.commands,
	disputes: { accept_intentional_up_to: 'medium', max_rounds: 1 },
	verdict: {
		blocking_severity: 'medium',
		mode: 'approve',
		never_approve: [],
		status_branches: [],
	},
	models: {
		router: { model: 'gpt-6-luna', effort: 'low' },
		reviewer: [
			{ model: 'gpt-6.1-sol', effort: 'high' },
			{ model: 'claude-opus-5-5', effort: 'high' },
		],
		agents: { model: 'gpt-6.1-sol', effort: 'high' },
		validator: 'cross',
	},
	identity: { previous: ['github-actions'] },
	risk: {
		enabled: false,
		labels: { low: 'Low Risk', medium: 'Medium Risk', high: 'High Risk' },
		floors: [],
		assets: DEFAULT_PRESET.risk.assets,
		reviews_per_head: 3,
		model: 'validator',
	},
} as const satisfies ReviewConfig

layer(Layer.empty)('parseReviewConfig', test => {
	for (const text of [
		undefined,
		'',
		'   \n',
		'# only a comment\n',
		'{}',
		'extends: mng:default',
	])
		test.effect(
			`uses every documented default for ${JSON.stringify(text)}`,
			() =>
				Effect.gen(function* () {
					expect(yield* parseReviewConfig(text)).toEqual(SPEC_DEFAULTS)
					expect(DEFAULT_PRESET).toEqual(SPEC_DEFAULTS)
				})
		)

	test.effect(
		'merges partial settings and replaces arrays without changing the preset',
		() =>
			Effect.gen(function* () {
				const parsed = yield* parseReviewConfig(
					'comments: {max_nits: 2}\nmodels: {router: {model: custom}}\nskip: {authors: []}'
				)
				expect(parsed.comments).toEqual({
					...DEFAULT_PRESET.comments,
					max_nits: 2,
				})
				expect(parsed.models.router).toEqual({
					...DEFAULT_PRESET.models.router,
					model: 'custom',
				})
				expect(parsed.skip.authors).toEqual([])
				expect(yield* parseReviewConfig(undefined)).toEqual(SPEC_DEFAULTS)
			})
	)

	test.effect('reads exact branch names in verdict.status_branches', () =>
		Effect.gen(function* () {
			expect(
				(yield* parseReviewConfig(
					'verdict:\n  status_branches: [develop, release/next]'
				)).verdict.status_branches
			).toEqual(['develop', 'release/next'])
		})
	)

	test.effect(
		'allocates every preset array and reviewer object independently for each parse',
		() =>
			Effect.gen(function* () {
				const first = yield* parseReviewConfig(undefined)
				const second = yield* parseReviewConfig('{}')
				const presetArrays = [
					DEFAULT_PRESET.commands.allow,
					DEFAULT_PRESET.risk_paths,
					DEFAULT_PRESET.skip.authors,
					DEFAULT_PRESET.skip.labels,
					DEFAULT_PRESET.skip.targets,
					DEFAULT_PRESET.skip.paths,
					DEFAULT_PRESET.labels.always_review,
					DEFAULT_PRESET.verdict.never_approve,
					DEFAULT_PRESET.verdict.status_branches,
					DEFAULT_PRESET.models.reviewer,
				]
				const firstArrays = [
					first.commands.allow,
					first.risk_paths,
					first.skip.authors,
					first.skip.labels,
					first.skip.targets,
					first.skip.paths,
					first.labels.always_review,
					first.verdict.never_approve,
					first.verdict.status_branches,
					first.models.reviewer,
				]
				const secondArrays = [
					second.commands.allow,
					second.risk_paths,
					second.skip.authors,
					second.skip.labels,
					second.skip.targets,
					second.skip.paths,
					second.labels.always_review,
					second.verdict.never_approve,
					second.verdict.status_branches,
					second.models.reviewer,
				]
				for (const [index, values] of firstArrays.entries()) {
					expect(values).not.toBe(presetArrays[index])
					expect(values).not.toBe(secondArrays[index])
				}
				expect(first.models.reviewer[0]).not.toBe(
					DEFAULT_PRESET.models.reviewer[0]
				)
				expect(first.models.reviewer[0]).not.toBe(second.models.reviewer[0])
				expect(DEFAULT_PRESET).toEqual(SPEC_DEFAULTS)
			})
	)

	test.effect(
		'normalizes a single reviewer and inherits missing effort from the first preset reviewer',
		() =>
			Effect.gen(function* () {
				expect(
					(yield* parseReviewConfig(
						'models: {reviewer: {model: claude-opus-5-5}}'
					)).models.reviewer
				).toEqual([
					{
						model: 'claude-opus-5-5',
						effort: DEFAULT_PRESET.models.reviewer[0].effort,
					},
				])
				expect(
					(yield* parseReviewConfig(
						'models: {reviewer: {model: claude-opus-5-5, effort: low}}'
					)).models.reviewer
				).toEqual([{ model: 'claude-opus-5-5', effort: 'low' }])
				expect(yield* parseReviewConfig(undefined)).toEqual(SPEC_DEFAULTS)
			})
	)

	test.effect('keeps replacement reviewer models in repository order', () =>
		Effect.gen(function* () {
			expect(
				(yield* parseReviewConfig(
					'models:\n  reviewer:\n    - {model: claude-opus-5-5, effort: low}\n    - {model: test-reviewer, effort: medium}'
				)).models.reviewer
			).toEqual([
				{ model: 'claude-opus-5-5', effort: 'low' },
				{ model: 'test-reviewer', effort: 'medium' },
			])
		})
	)

	for (const [yaml, expected] of [
		['cross', 'cross'],
		[
			'{model: claude-opus-5-5, effort: medium}',
			{ model: 'claude-opus-5-5', effort: 'medium' },
		],
	] as const)
		test.effect(`accepts validator ${yaml}`, () =>
			Effect.gen(function* () {
				expect(
					(yield* parseReviewConfig(`models: {validator: ${yaml}}`)).models
						.validator
				).toEqual(expected)
			})
		)

	for (const [yaml, path] of [
		['typo: true', 'typo'],
		['comments: {max_nit: 3}', 'comments.max_nit'],
		['models: {router: {temp: 0.2}}', 'models.router.temp'],
		['skip: {unknown: []}', 'skip.unknown'],
		['models: {nits: {model: test-model, effort: medium}}', 'models.nits'],
		['models: {fallback: null}', 'models.fallback'],
		['features: {unknown: off}', 'features.unknown'],
		['limits: {unknown: 1}', 'limits.unknown'],
		['labels: {depth: {typo: deep}}', 'labels.depth.typo'],
		['disputes: {unknown: 1}', 'disputes.unknown'],
		['commands: {unknown: 1}', 'commands.unknown'],
		['verdict: {unknown: true}', 'verdict.unknown'],
		['models: {reviewer: {model: custom, temp: 1}}', 'models.reviewer.temp'],
	])
		test.effect(`rejects unknown key ${path}`, () =>
			Effect.gen(function* () {
				const error = yield* Effect.flip(parseReviewConfig(yaml, 'rules.yml'))
				expect(error).toBeInstanceOf(ConfigError)
				expect(error.source).toBe('rules.yml')
				expect(error.reason).toContain(`unknown key "${path}"`)
				expect(error.message).toBe(`${error.source}: ${error.reason}`)
			})
		)

	for (const [yaml, path] of [
		['limits: {concurrency: 0}', 'limits.concurrency'],
		['comments: {summary: "yes"}', 'comments.summary'],
		['comments: {max_nits: 1.5}', 'comments.max_nits'],
		['features: {agents: sometimes}', 'features.agents'],
		['risk_paths: src/auth', 'risk_paths'],
		['commands: {allow: author-a}', 'commands.allow'],
		['commands: {allow: [42]}', 'commands.allow.0'],
		['depth: extreme', 'depth'],
		['models: {reviewer: []}', 'models.reviewer'],
		[
			'models: {reviewer: [{model: test-reviewer, effort: low}, {model: test-reviewer, effort: high}]}',
			'models.reviewer',
		],
		['models: {validator: other}', 'models.validator'],
		['models: {validator: ""}', 'models.validator'],
		['models: {validator: gpt-6.1-sol}', 'models.validator'],
		['skip: {forks: null}', 'skip.forks'],
		['extends: local', 'extends'],
		['extends: 42', 'extends'],
		[
			'models: {reviewer: [{model: custom, effort: extreme}]}',
			'models.reviewer.0.effort',
		],
		[
			'models: {validator: {model: custom, effort: extreme}}',
			'models.validator.effort',
		],
	])
		test.effect(`rejects invalid value ${yaml} and names ${path}`, () =>
			Effect.gen(function* () {
				const error = yield* Effect.flip(parseReviewConfig(yaml))
				expect(error).toBeInstanceOf(ConfigError)
				expect(error.source).toBe(CONFIG_PATH)
				expect(error.reason).toContain(path)
			})
		)

	test.effect('reports all unknown keys as separate dotted clauses', () =>
		Effect.gen(function* () {
			const error = yield* Effect.flip(
				parseReviewConfig(
					'typo: true\ncomments: {max_nit: 1}\nskip: {unknown: []}'
				)
			)
			expect(error.reason.split('; ').toSorted()).toEqual(
				[
					'unknown key "typo"',
					'unknown key "comments.max_nit"',
					'unknown key "skip.unknown"',
				].toSorted()
			)
		})
	)

	test.effect('reports invalid YAML with the given source', () =>
		Effect.gen(function* () {
			const error = yield* Effect.flip(
				parseReviewConfig('comments: [', 'rules.yml')
			)
			expect(error).toBeInstanceOf(ConfigError)
			expect(error.source).toBe('rules.yml')
			expect(error.message).toContain('rules.yml: invalid YAML')
		})
	)

	for (const yaml of ['[]', '- item', 'true', '42', 'text'])
		test.effect(`rejects non-mapping ${yaml}`, () =>
			Effect.gen(function* () {
				expect((yield* Effect.flip(parseReviewConfig(yaml))).reason).toBe(
					'expected a mapping at the top level'
				)
			})
		)
})

layer(Layer.empty)('depth token config', test => {
	test.effect(
		'merges a partial depth override without changing other depths or the preset',
		() =>
			Effect.gen(function* () {
				expect(
					(yield* parseReviewConfig('limits: {tokens_by_depth: {quick: 123}}'))
						.limits.tokens_by_depth
				).toEqual({ ...DEFAULT_PRESET.limits.tokens_by_depth, quick: 123 })
				expect(
					(yield* parseReviewConfig(undefined)).limits.tokens_by_depth
				).toEqual(DEFAULT_PRESET.limits.tokens_by_depth)
			})
	)
	for (const depth of ['quick', 'balanced', 'deep'])
		for (const value of ['0', '-1', '1.5', 'null', '"100"'])
			test.effect(`rejects ${depth} budget ${value}`, () =>
				Effect.gen(function* () {
					expect(
						(yield* Effect.flip(
							parseReviewConfig(
								`limits: {tokens_by_depth: {${depth}: ${value}}}`
							)
						)).reason
					).toContain(`limits.tokens_by_depth.${depth}`)
				})
			)
	test.effect('rejects an unknown depth key with its full path', () =>
		Effect.gen(function* () {
			expect(
				(yield* Effect.flip(
					parseReviewConfig('limits: {tokens_by_depth: {extreme: 100}}')
				)).reason
			).toContain('limits.tokens_by_depth.extreme')
		})
	)
})

layer(Layer.empty)('previous bot identities', test => {
	for (const previous of ['["mng-review[bot]"]', '[""]', 'mng-review'])
		test.effect(
			`rejects identity.previous ${previous} and names the field`,
			() =>
				Effect.gen(function* () {
					const failure = yield* parseReviewConfig(
						`identity: {previous: ${previous}}`
					).pipe(Effect.flip)
					expect(failure).toBeInstanceOf(ConfigError)
					expect(failure.message).toContain('identity.previous')
				})
		)
	test.effect(
		'inherits the preset when absent and accepts an empty or replacement list',
		() =>
			Effect.gen(function* () {
				expect((yield* parseReviewConfig('{}')).identity).toEqual(
					DEFAULT_PRESET.identity
				)
				expect(
					(yield* parseReviewConfig('identity: {previous: []}')).identity
						.previous
				).toEqual([])
				expect(
					(yield* parseReviewConfig('identity: {previous: [mng-review]}'))
						.identity.previous
				).toEqual(['mng-review'])
			})
	)
})

layer(Layer.empty)('mention command config', test => {
	test.effect('inherits command defaults when the section is absent', () =>
		Effect.gen(function* () {
			expect((yield* parseReviewConfig('{}')).commands).toEqual(
				DEFAULT_PRESET.commands
			)
		})
	)
	test.effect('reads the allowed logins and manual run limit', () =>
		Effect.gen(function* () {
			expect(
				(yield* parseReviewConfig('commands: {allow: [author-a, AUTHOR-B]}'))
					.commands
			).toEqual({ allow: ['author-a', 'AUTHOR-B'] })
		})
	)
	test.effect('inherits omitted command settings on partial overrides', () =>
		Effect.gen(function* () {
			expect(
				(yield* parseReviewConfig('commands: {allow: [author-a]}')).commands
			).toEqual({ ...DEFAULT_PRESET.commands, allow: ['author-a'] })
			expect((yield* parseReviewConfig('{}')).commands).toEqual(
				DEFAULT_PRESET.commands
			)
		})
	)
	test.effect('rejects commands.max_runs, since commands have no cap', () =>
		Effect.gen(function* () {
			const error = yield* parseReviewConfig('commands: {max_runs: 3}').pipe(
				Effect.flip
			)
			expect(error).toBeInstanceOf(ConfigError)
			expect(error.source).toBe(CONFIG_PATH)
			expect(error.reason).toContain('unknown key "commands.max_runs"')
		})
	)
})

layer(Layer.empty)('risk config', test => {
	test.effect('inherits risk defaults when absent or empty', () =>
		Effect.gen(function* () {
			expect((yield* parseReviewConfig('{}')).risk).toEqual(DEFAULT_PRESET.risk)
			expect((yield* parseReviewConfig('risk: {}')).risk).toEqual(
				DEFAULT_PRESET.risk
			)
		})
	)
	test.effect(
		'defaults a floor exclude and level without replacing other risk defaults',
		() =>
			Effect.gen(function* () {
				expect(
					(yield* parseReviewConfig(
						'risk: {enabled: true, floors: [{name: critical-area, paths: [src/**]}]}'
					)).risk
				).toEqual({
					...DEFAULT_PRESET.risk,
					enabled: true,
					floors: [
						{
							name: 'critical-area',
							paths: ['src/**'],
							exclude: [],
							level: 'medium',
						},
					],
				})
			})
	)
	test.effect('preserves explicit floor settings and partial labels', () =>
		Effect.gen(function* () {
			expect(
				(yield* parseReviewConfig(
					'risk: {labels: {high: Owner Review}, floors: [{name: critical, paths: [src/**], exclude: [src/generated/**], level: high}], assets: [], reviews_per_head: 1}'
				)).risk
			).toEqual({
				...DEFAULT_PRESET.risk,
				labels: { ...DEFAULT_PRESET.risk.labels, high: 'Owner Review' },
				floors: [
					{
						name: 'critical',
						paths: ['src/**'],
						exclude: ['src/generated/**'],
						level: 'high',
					},
				],
				assets: [],
				reviews_per_head: 1,
			})
		})
	)
	for (const [yaml, path] of [
		[
			'{floors: [{name: duplicate, paths: [a]}, {name: duplicate, paths: [b]}]}',
			'risk.floors',
		],
		...[
			'',
			'Upper',
			'with_space',
			'-edge',
			'edge-',
			'a'.repeat(41),
			'built-in:github',
		].map(name => [
			`{floors: [{name: "${name}", paths: [src/**]}]}`,
			'risk.floors.0.name',
		]),
		['{floors: [{name: area, paths: []}]}', 'risk.floors.0.paths'],
		[
			'{floors: [{name: area, paths: [src/**], level: low}]}',
			'risk.floors.0.level',
		],
		['{labels: {low: Same, medium: same}}', 'risk.labels'],
		['{labels: {low: "  Same  ", high: SAME}}', 'risk.labels'],
		...['low', 'medium', 'high'].map(level => [
			`{labels: {${level}: Blocked}}`,
			`risk.labels.${level}`,
		]),
		['{labels: {high: bLoCkEd}}', 'risk.labels.high'],
		['{unknown: true}', 'risk.unknown'],
		['{labels: {unknown: label}}', 'risk.labels.unknown'],
		[
			'{floors: [{name: area, paths: [src/**], unknown: true}]}',
			'risk.floors.0.unknown',
		],
		...['0', '-1', '1.5', 'null', '"3"'].map(value => [
			`{reviews_per_head: ${value}}`,
			'risk.reviews_per_head',
		]),
	])
		test.effect(`rejects risk ${yaml}`, () =>
			Effect.gen(function* () {
				const error = yield* Effect.flip(parseReviewConfig(`risk: ${yaml}`))
				expect(error).toBeInstanceOf(ConfigError)
				expect(error.reason).toContain(path)
			})
		)
})
