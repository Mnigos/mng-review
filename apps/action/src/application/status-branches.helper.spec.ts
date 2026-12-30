import { layer } from '@effect/vitest'
import { ConfigError } from '@mng-review/domain'
import { Effect, Layer, Logger } from 'effect'
import { RULES } from '../shared/mocks/review-report.helper'
import type { PublishContext } from './publish-run.types'
import { readStatusBranches } from './status-branches.helper'

const CONTEXT = {
	engineCommit: 'engine',
	pullNumber: 17,
	head: 'head',
	baseBranch: 'lenient',
	event: { pr: { labels: [], draft: false, fork: false, trigger: 'auto' } },
} as const satisfies PublishContext

layer(Layer.empty)('readStatusBranches warnings', test => {
	for (const [defaultBranch, cause] of [
		['', 'the default branch is not known'],
		['main', 'missing default branch rules'],
	] as const)
		test.effect(`an absent status allowlist warns once when ${cause}`, () =>
			Effect.gen(function* () {
				const logSpy = vi.fn<(message: unknown, level: string) => void>()
				const logger = Logger.make(({ message, logLevel }) =>
					logSpy(message, logLevel)
				)
				const loadSpy = vi.fn(() =>
					Effect.fail(
						new ConfigError({
							source: '.mng/review.yml',
							reason: 'missing default branch rules',
						})
					)
				)
				expect(
					yield* readStatusBranches(
						{ load: loadSpy },
						{ ...CONTEXT, risk: { environment: '', defaultBranch } }
					).pipe(Effect.provide(Logger.layer([logger])))
				).toEqual([])
				expect(loadSpy.mock.calls).toEqual(
					defaultBranch === '' ? [] : [['refs/remotes/origin/main']]
				)
				expect(logSpy).toHaveBeenCalledOnce()
				const [message, level] = logSpy.mock.calls[0] ?? []
				expect(level).toBe('Warn')
				expect(String(message)).toContain(cause)
				expect(String(message)).toContain('gets no green status')
			})
		)
	test.effect(
		'the reviewed default branch needs no extra rules or warning',
		() =>
			Effect.gen(function* () {
				const loadSpy = vi.fn(() => Effect.succeed(RULES))
				const logSpy = vi.fn()
				expect(
					yield* readStatusBranches(
						{ load: loadSpy },
						{
							...CONTEXT,
							baseBranch: 'main',
							risk: { environment: '', defaultBranch: 'main' },
						}
					).pipe(Effect.provide(Logger.layer([Logger.make(logSpy)])))
				).toEqual([])
				expect(loadSpy).not.toHaveBeenCalled()
				expect(logSpy).not.toHaveBeenCalled()
			})
	)
})
