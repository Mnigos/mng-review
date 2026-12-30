import { layer } from '@effect/vitest'
import { ConfigError, toReviewDigest } from '@mng-review/domain'
import { Effect, Layer } from 'effect'
// oxlint-disable-next-line no-restricted-imports -- Reuse the shared bot-owned bug thread fixture.
import { botThread } from '../../../../packages/github/src/shared/mocks/publish-test.helper'
import { BINDING_ENV, EVENT } from '../shared/mocks/outcome-file.helper'
import { RULES } from '../shared/mocks/review-report.helper'
import {
	type DigestInput,
	isStandingCurrent,
	mayRepeat,
	readReviewDigest,
} from './review-digest.helper'

const EVENT_ON_MAIN = {
	...EVENT,
	action: 'labeled',
	pr: { ...EVENT.pr, target: 'main' },
} as const
const PRIOR = {
	runs: 1,
	head: EVENT.headSha,
	base: 'main',
	digest: 'last-digest',
} as const
const INPUT = {
	event: EVENT_ON_MAIN,
	baseSha: EVENT.baseSha,
	headSha: EVENT.headSha,
	engineCommit: BINDING_ENV.engineCommit,
	rules: RULES,
} as const satisfies DigestInput

describe('mayRepeat', () => {
	test('requires a prior digest for the same head and a known base branch', () => {
		const { digest: _digest, ...legacy } = PRIOR
		const { base: _base, ...noBase } = PRIOR
		expect(mayRepeat(PRIOR, EVENT_ON_MAIN)).toBe(true)
		expect(mayRepeat(undefined, EVENT_ON_MAIN)).toBe(false)
		expect(mayRepeat(legacy, EVENT_ON_MAIN)).toBe(false)
		expect(mayRepeat(noBase, EVENT_ON_MAIN)).toBe(false)
		expect(mayRepeat({ ...PRIOR, head: 'old-head' }, EVENT_ON_MAIN)).toBe(false)
		expect(mayRepeat({ ...PRIOR, base: 'develop' }, EVENT_ON_MAIN)).toBe(false)
	})

	test('keeps edited, newly ready and reopened pull requests and manual requests out of deduplication', () => {
		expect(mayRepeat(PRIOR, { ...EVENT_ON_MAIN, action: 'edited' })).toBe(false)
		expect(
			mayRepeat(PRIOR, { ...EVENT_ON_MAIN, action: 'ready_for_review' })
		).toBe(false)
		expect(mayRepeat(PRIOR, { ...EVENT_ON_MAIN, action: 'reopened' })).toBe(
			false
		)
		expect(
			mayRepeat(PRIOR, {
				...EVENT_ON_MAIN,
				pr: { ...EVENT_ON_MAIN.pr, trigger: 'manual' },
			})
		).toBe(false)
	})
})

describe('isStandingCurrent', () => {
	const cleanPrior = { unthreadedBugs: 0, waiting: [] } as const

	test.each([
		[undefined, false, false],
		['error', false, false],
		['pending', false, false],
		['failure', false, true],
		['success', true, false],
	] as const)(
		'checks %s on a clean head and with an open bug',
		(state, clean, blocked) => {
			expect(
				isStandingCurrent({ state, threads: [], dismissed: false }, cleanPrior)
			).toBe(clean)
			expect(
				isStandingCurrent(
					{ state, threads: [botThread()], dismissed: false },
					cleanPrior
				)
			).toBe(blocked)
		}
	)

	test('a resolved bug thread leaves success current', () => {
		expect(
			isStandingCurrent(
				{
					state: 'success',
					threads: [botThread({ resolved: true })],
					dismissed: false,
				},
				cleanPrior
			)
		).toBe(true)
	})

	test.each([
		['success', false, false],
		['failure', false, true],
		['success', true, true],
		['failure', true, false],
	] as const)(
		'checks %s on a thread sent to the owner, resolved=%s',
		(state, resolved, current) => {
			const thread = botThread({ resolved, sentToOwner: true })
			const threads = [
				{
					...thread,
					marker: { ...thread.marker, kind: 'unverified' as const },
				},
			]
			expect(
				isStandingCurrent({ state, threads, dismissed: false }, cleanPrior)
			).toBe(current)
		}
	)

	test.each([{ waiting: ['thread'] }, { unthreadedBugs: 1 }] as const)(
		'success is stale with %j while failure is current',
		prior => {
			expect(
				isStandingCurrent(
					{ state: 'success', threads: [], dismissed: false },
					prior
				)
			).toBe(false)
			expect(
				isStandingCurrent(
					{ state: 'failure', threads: [], dismissed: false },
					prior
				)
			).toBe(true)
		}
	)

	test('a dismissal invalidates success and failure even when they match the threads', () => {
		expect(
			isStandingCurrent(
				{ state: 'success', threads: [], dismissed: true },
				cleanPrior
			)
		).toBe(false)
		expect(
			isStandingCurrent(
				{ state: 'failure', threads: [botThread()], dismissed: true },
				cleanPrior
			)
		).toBe(false)
	})
})

layer(Layer.empty)('readReviewDigest', test => {
	test.effect('uses the merge base of the exact review commits', () =>
		Effect.gen(function* () {
			const mergeBase = 'merged-ancestor'
			const mergeBaseSpy = vi.fn(() => Effect.succeed(mergeBase))
			expect(yield* readReviewDigest({ mergeBase: mergeBaseSpy }, INPUT)).toBe(
				toReviewDigest({
					mergeBase,
					engineCommit: INPUT.engineCommit,
					pr: INPUT.event.pr,
					rules: INPUT.rules,
				})
			)
			expect(mergeBaseSpy).toHaveBeenCalledExactlyOnceWith(
				INPUT.baseSha,
				INPUT.headSha
			)
		})
	)

	test.effect(
		'omits the digest without an engine commit or a readable merge base',
		() =>
			Effect.gen(function* () {
				const mergeBaseSpy = vi.fn(() =>
					Effect.fail(
						new ConfigError({ source: 'git', reason: 'no merge base' })
					)
				)
				expect(
					yield* readReviewDigest(
						{ mergeBase: mergeBaseSpy },
						{ ...INPUT, engineCommit: undefined }
					)
				).toBeUndefined()
				expect(mergeBaseSpy).not.toHaveBeenCalled()
				expect(
					yield* readReviewDigest({ mergeBase: mergeBaseSpy }, INPUT)
				).toBeUndefined()
				expect(mergeBaseSpy).toHaveBeenCalledExactlyOnceWith(
					INPUT.baseSha,
					INPUT.headSha
				)
			})
	)
})
