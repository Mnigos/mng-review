import {
	reviewAnswers,
	SUMMARY_MARKER,
} from '../../../shared/mocks/publish-test.helper'
import { toMarkerComment } from '../presentation/thread-comment.formatter'
import { parseSummaryMarker } from './publish-marker.parser'
import type { SummaryMarker } from './publish-marker.schema'
import { MARKER_VERSION, MAX_ANSWER_ENTRIES } from './publish.constants'
import {
	getCarriedBugs,
	type MarkerUpdate,
	toNextSummaryMarker,
	toAnsweredMarker,
	isOtherBase,
	toHoldFlags,
	toJudgedMarker,
	toReadMarker,
	toRepliedMarker,
} from './summary-marker.helper'

describe('isOtherBase', () => {
	test.each([
		['lenient', 'main', true],
		['main', 'main', false],
		[undefined, 'main', false],
		['lenient', undefined, false],
		[undefined, undefined, false],
	] as const)(
		'compares marked base %s with current base %s',
		(marked, current, expected) => {
			const marker = marked === undefined ? {} : { base: marked }
			expect(isOtherBase(marker, current)).toBe(expected)
		}
	)
})

describe('toNextSummaryMarker', () => {
	test('a finished run replaces the reviewed head and unthreaded bug count', () => {
		expect(
			toNextSummaryMarker(
				{ ...SUMMARY_MARKER, runs: 4, finished: false, unthreadedBugs: 3 },
				{ head: 'next', finished: true, partial: false, unthreadedBugs: 2 }
			)
		).toEqual({
			v: MARKER_VERSION,
			runs: 5,
			head: 'next',
			finished: true,
			unthreadedBugs: 2,
		})
	})

	/** A marker a write whose own read left a node out wrote: unfinished and failed. */
	const incomplete = {
		...SUMMARY_MARKER,
		runs: 4,
		finished: false,
		failed: true,
	} as const
	for (const [name, update] of [
		['a full run that did not finish', { finished: false, partial: false }],
		['a partial run', { finished: true, partial: true }],
	] as const)
		test(`${name} keeps the hold of a marker an incomplete write left`, () => {
			expect(
				toNextSummaryMarker(incomplete, {
					head: SUMMARY_MARKER.head,
					unthreadedBugs: 0,
					...update,
				})
			).toMatchObject({ finished: false, failed: true })
		})
	test('a full run that finished replaces the hold of a marker an incomplete write left', () => {
		const next = toNextSummaryMarker(incomplete, {
			head: SUMMARY_MARKER.head,
			finished: true,
			partial: false,
			unthreadedBugs: 0,
		})
		expect(next.finished).toBe(true)
		expect(next.failed).toBeUndefined()
	})

	test.each([0, 7])(
		'an unfinished run keeps the last finished head and count despite %s new bugs',
		unthreadedBugs => {
			expect(
				toNextSummaryMarker(
					{ ...SUMMARY_MARKER, runs: 4, finished: true, unthreadedBugs: 3 },
					{ head: 'next', finished: false, partial: false, unthreadedBugs }
				)
			).toEqual({
				...SUMMARY_MARKER,
				runs: 5,
				finished: false,
				unthreadedBugs: 3,
			})
		}
	)

	test('the first finished run records its head and count', () => {
		expect(
			toNextSummaryMarker(undefined, {
				head: 'first',
				finished: true,
				partial: false,
				unthreadedBugs: 2,
			})
		).toEqual({
			v: MARKER_VERSION,
			runs: 1,
			head: 'first',
			finished: true,
			unthreadedBugs: 2,
		})
	})

	test('the first unfinished run records its base and bug count without a head', () => {
		expect(
			toNextSummaryMarker(undefined, {
				head: 'partial',
				base: 'main',
				finished: false,
				partial: false,
				unthreadedBugs: 2,
			})
		).toEqual({
			v: MARKER_VERSION,
			runs: 1,
			base: 'main',
			finished: false,
			unthreadedBugs: 2,
		})
	})

	test.each([undefined, 3])(
		'a finished clean run omits zero and clears a previous count of %s',
		unthreadedBugs => {
			expect(
				toNextSummaryMarker(
					{ ...SUMMARY_MARKER, unthreadedBugs },
					{ head: 'clean', finished: true, partial: false, unthreadedBugs: 0 }
				)
			).toEqual({
				v: MARKER_VERSION,
				runs: SUMMARY_MARKER.runs + 1,
				head: 'clean',
				finished: true,
			})
		}
	)

	test('an unfinished run preserves a legacy marker without adding a count', () => {
		expect(
			toNextSummaryMarker(SUMMARY_MARKER, {
				head: 'partial',
				finished: false,
				partial: false,
				unthreadedBugs: 2,
			})
		).toEqual({
			...SUMMARY_MARKER,
			runs: SUMMARY_MARKER.runs + 1,
			finished: false,
		})
	})
})

const PREVIOUS = {
	v: MARKER_VERSION,
	runs: 8,
	manualRuns: 2,
	head: 'last-full-head',
	finished: true,
} as const satisfies SummaryMarker

describe('toNextSummaryMarker partial review rules', () => {
	test.each([undefined, 'lenient'] as const)(
		'a partial run preserves a marker without a head and with base %s',
		base => {
			const previous = {
				v: MARKER_VERSION,
				runs: 1,
				finished: false,
				...(base === undefined ? {} : { base }),
			} as const satisfies SummaryMarker
			expect(
				toNextSummaryMarker(previous, {
					head: 'new-head',
					base: 'main',
					finished: true,
					partial: true,
					unthreadedBugs: 0,
				})
			).toEqual({ ...previous, runs: 2 })
		}
	)

	test('a full finished run advances the head and keeps the reserved manual runs', () => {
		expect(
			toNextSummaryMarker(PREVIOUS, {
				head: 'new-head',
				finished: true,
				partial: false,
				unthreadedBugs: 0,
			})
		).toEqual({
			...PREVIOUS,
			runs: 9,
			head: 'new-head',
			finished: true,
		})
	})
	test('an unfinished full run retains the prior head and resets finished', () => {
		expect(
			toNextSummaryMarker(PREVIOUS, {
				head: 'partial-head',
				finished: false,
				partial: false,
				unthreadedBugs: 0,
			})
		).toEqual({
			...PREVIOUS,
			runs: 9,
			finished: false,
		})
	})
	test.each([false, true])(
		'an agent-only run retains finished=%s and the prior full head',
		finished => {
			expect(
				toNextSummaryMarker(
					{ ...PREVIOUS, finished },
					{
						head: 'agent-head',
						finished: !finished,
						partial: true,
						unthreadedBugs: 0,
					}
				)
			).toEqual({
				...PREVIOUS,
				finished,
				runs: 9,
			})
		}
	)
	test.each([false, true])(
		'an agent-only first run never claims a full head, answered=%s',
		finished => {
			expect(
				toNextSummaryMarker(undefined, {
					head: 'agent-head',
					finished,
					partial: true,
					unthreadedBugs: 0,
				})
			).toEqual({
				v: MARKER_VERSION,
				runs: 1,
				finished: false,
			})
		}
	)
	test.each([undefined, 0])(
		'preserves the manual count from legacy or zero marker %s',
		manualRuns => {
			const previous = {
				v: MARKER_VERSION,
				runs: 1,
				...(manualRuns === undefined ? {} : { manualRuns }),
			} as const
			expect(
				toNextSummaryMarker(previous, {
					head: 'new-head',
					finished: true,
					partial: false,
					unthreadedBugs: 0,
				})
			).toEqual({
				v: MARKER_VERSION,
				runs: 2,
				...(manualRuns === undefined ? {} : { manualRuns }),
				head: 'new-head',
				finished: true,
			})
		}
	)
	test.each([false, true])(
		'first full run finished=%s only records a head if finished',
		finished => {
			expect(
				toNextSummaryMarker(undefined, {
					head: 'first-head',
					finished,
					partial: false,
					unthreadedBugs: 0,
				})
			).toEqual({
				v: MARKER_VERSION,
				runs: 1,
				finished,
				...(finished ? { head: 'first-head' } : {}),
			})
		}
	)
	test('does not mutate the previous marker', () => {
		const previous = structuredClone(PREVIOUS)
		toNextSummaryMarker(previous, {
			head: 'new-head',
			finished: true,
			partial: false,
			unthreadedBugs: 0,
		})
		expect(previous).toEqual(PREVIOUS)
	})
})

describe('toNextSummaryMarker review digest', () => {
	const previous = {
		...PREVIOUS,
		base: 'main',
		digest: 'first-digest',
	} as const
	const update = {
		head: 'new-head',
		base: 'develop',
		digest: 'next-digest',
		unthreadedBugs: 0,
	} as const

	test('replaces the full review head, base and digest together', () => {
		expect(
			toNextSummaryMarker(previous, {
				...update,
				finished: true,
				partial: false,
			})
		).toEqual({
			...previous,
			head: update.head,
			base: update.base,
			digest: update.digest,
			runs: previous.runs + 1,
		})
	})

	test.each([
		{ partial: false, finished: false },
		{ partial: true, finished: true },
		{ partial: true, finished: false },
	] as const)('carries the full review digest after %j', flags => {
		expect(toNextSummaryMarker(previous, { ...update, ...flags })).toEqual({
			...previous,
			runs: previous.runs + 1,
			finished: flags.partial,
		})
	})

	test('clears the old digest when a new full review has none', () => {
		const { digest: _digest, ...withoutDigest } = update
		expect(
			toNextSummaryMarker(previous, {
				...withoutDigest,
				finished: true,
				partial: false,
			})
		).not.toHaveProperty('digest')
	})

	test('retains the digest across a reply-only write', () => {
		expect(
			toRepliedMarker(previous, { added: ['thread'], cleared: new Set() })
		).toEqual({ ...previous, needsOwner: ['thread'] })
	})
})

describe('toNextSummaryMarker unthreaded bugs', () => {
	test('a full finished review replaces the previous count', () => {
		expect(
			toNextSummaryMarker(
				{ ...PREVIOUS, unthreadedBugs: 3 },
				{
					head: 'new-head',
					finished: true,
					partial: false,
					unthreadedBugs: 2,
				}
			)
		).toEqual({ ...PREVIOUS, runs: 9, head: 'new-head', unthreadedBugs: 2 })
	})
	test('a clean full finished review omits the cleared count', () => {
		expect(
			toNextSummaryMarker(
				{ ...PREVIOUS, unthreadedBugs: 3 },
				{
					head: PREVIOUS.head,
					finished: true,
					partial: false,
					unthreadedBugs: 0,
				}
			)
		).toEqual({ ...PREVIOUS, runs: 9 })
	})
	for (const unthreadedBugs of [0, 5])
		for (const partial of [false, true])
			test(`an unfinished run keeps prior bugs, partial=${partial}, new count=${unthreadedBugs}`, () => {
				expect(
					toNextSummaryMarker(
						{ ...PREVIOUS, unthreadedBugs: 3 },
						{
							head: 'new-head',
							finished: false,
							partial,
							unthreadedBugs,
						}
					)
				).toEqual({
					...PREVIOUS,
					runs: 9,
					finished: partial,
					unthreadedBugs: 3,
				})
			})
	test('a finished agent-only run keeps prior bugs instead of its own count', () => {
		expect(
			toNextSummaryMarker(
				{ ...PREVIOUS, unthreadedBugs: 3 },
				{
					head: 'new-head',
					finished: true,
					partial: true,
					unthreadedBugs: 5,
				}
			)
		).toEqual({ ...PREVIOUS, runs: 9, unthreadedBugs: 3 })
	})
	test('another unfinished full review adds its bugs to a marker without a head', () => {
		expect(
			toNextSummaryMarker(
				{
					v: MARKER_VERSION,
					runs: 1,
					base: 'main',
					finished: false,
					unthreadedBugs: 1,
				},
				{
					head: 'new-head',
					base: 'main',
					finished: false,
					partial: false,
					unthreadedBugs: 2,
				}
			)
		).toEqual({
			v: MARKER_VERSION,
			runs: 2,
			base: 'main',
			finished: false,
			unthreadedBugs: 3,
		})
	})
})

describe('getCarriedBugs', () => {
	for (const partial of [false, true])
		for (const head of ['head', 'other-head', undefined])
			for (const unthreadedBugs of [undefined, 0, 3])
				test(`partial=${partial}, marker head=${head}, bugs=${unthreadedBugs}`, () => {
					expect(
						getCarriedBugs(
							{ ...SUMMARY_MARKER, head, unthreadedBugs },
							{ head: 'head', partial, finished: true, unthreadedBugs: 0 }
						)
					).toBe(partial && head === 'head' ? (unthreadedBugs ?? 0) : 0)
				})
	test('no previous marker carries no bugs', () => {
		expect(
			getCarriedBugs(undefined, {
				head: 'head',
				partial: true,
				finished: true,
				unthreadedBugs: 0,
			})
		).toBe(0)
	})
})

describe('summary marker accumulation on the reviewed head', () => {
	for (const partial of [false, true])
		for (const previousFinished of [false, true])
			for (const previousBugs of [undefined, 2])
				for (const sameHead of [false, true])
					for (const ownBugs of [0, 1])
						test(`partial=${partial}, previous finished=${previousFinished}, prior bugs=${previousBugs}, same head=${sameHead}, own bugs=${ownBugs}`, () => {
							const previous = {
								...PREVIOUS,
								finished: previousFinished,
								...(previousBugs === undefined
									? {}
									: { unthreadedBugs: previousBugs }),
							}
							const snapshot = structuredClone(previous)
							const update = {
								head: sameHead ? previous.head : 'other-head',
								partial,
								finished: partial,
								unthreadedBugs: ownBugs,
							} as const satisfies MarkerUpdate
							const total = (previousBugs ?? 0) + (sameHead ? ownBugs : 0)
							const marker = toNextSummaryMarker(previous, update)
							expect(marker).toEqual({
								...PREVIOUS,
								runs: PREVIOUS.runs + 1,
								finished: partial ? previousFinished : false,
								...(total > 0 ? { unthreadedBugs: total } : {}),
							})
							expect(getCarriedBugs(marker, update)).toBe(
								sameHead ? (previousBugs ?? 0) : 0
							)
							expect(previous).toEqual(snapshot)
						})
	test('an unfinished agent-only run adds its bug and preserves the finished full review', () => {
		const update = {
			head: PREVIOUS.head,
			partial: true,
			finished: false,
			unthreadedBugs: 1,
		} as const satisfies MarkerUpdate
		const marker = toNextSummaryMarker(
			{ ...PREVIOUS, unthreadedBugs: 2 },
			update
		)
		expect(marker).toEqual({ ...PREVIOUS, runs: 9, unthreadedBugs: 3 })
		expect(getCarriedBugs(marker, update)).toBe(2)
	})
	test('a finished full review on the same head replaces the count with only its own bugs', () => {
		const update = {
			head: PREVIOUS.head,
			partial: false,
			finished: true,
			unthreadedBugs: 1,
		} as const satisfies MarkerUpdate
		const marker = toNextSummaryMarker(
			{ ...PREVIOUS, unthreadedBugs: 2 },
			update
		)
		expect(marker).toEqual({ ...PREVIOUS, runs: 9, unthreadedBugs: 1 })
		expect(getCarriedBugs(marker, update)).toBe(0)
	})
	test('carried bugs never become negative when the recorded count is smaller than this run', () => {
		expect(
			getCarriedBugs(
				{ head: PREVIOUS.head, unthreadedBugs: 1 },
				{
					head: PREVIOUS.head,
					partial: false,
					finished: false,
					unthreadedBugs: 2,
				}
			)
		).toBe(0)
	})
})

describe('toNextSummaryMarker waiting threads', () => {
	test('adds new ids once, removes cleared ids and keeps the rest across heads', () => {
		expect(
			toNextSummaryMarker(
				{ ...SUMMARY_MARKER, needsOwner: ['cleared', 'kept'] },
				{
					head: 'new-head',
					finished: true,
					partial: false,
					unthreadedBugs: 0,
					waiting: { added: ['added', 'added'], cleared: new Set(['cleared']) },
				}
			).needsOwner
		).toEqual(['kept', 'added'])
	})
	test('omits the list when the last id is cleared', () => {
		expect(
			toNextSummaryMarker(
				{ ...SUMMARY_MARKER, needsOwner: ['cleared'] },
				{
					head: 'new-head',
					finished: true,
					partial: false,
					unthreadedBugs: 0,
					waiting: { added: [], cleared: new Set(['cleared']) },
				}
			)
		).not.toHaveProperty('needsOwner')
	})
	test('keeps the waiting list when no update was supplied', () => {
		expect(
			toNextSummaryMarker(
				{ ...SUMMARY_MARKER, needsOwner: ['kept'] },
				{ head: 'new-head', finished: false, partial: true, unthreadedBugs: 0 }
			).needsOwner
		).toEqual(['kept'])
	})
})

describe('toNextSummaryMarker failed runs', () => {
	const update = {
		head: 'head',
		finished: true,
		partial: false,
		unthreadedBugs: 0,
	} as const
	test('a finished full run with a failed run records it', () => {
		expect(
			toNextSummaryMarker(SUMMARY_MARKER, { ...update, failed: true })
		).toMatchObject({ head: 'head', finished: true, failed: true })
	})
	test('a finished full run with none failed clears an earlier failed flag', () => {
		expect(
			toNextSummaryMarker(
				{ ...SUMMARY_MARKER, failed: true },
				{ ...update, failed: false }
			)
		).not.toHaveProperty('failed')
	})
	test('an unfinished full run records no failed flag', () => {
		expect(
			toNextSummaryMarker(SUMMARY_MARKER, {
				...update,
				finished: false,
				failed: true,
			})
		).not.toHaveProperty('failed')
	})
	test('a partial run keeps the last full run failed flag', () => {
		expect(
			toNextSummaryMarker(
				{ ...SUMMARY_MARKER, head: 'head', finished: true, failed: true },
				{ ...update, partial: true, failed: false }
			)
		).toMatchObject({ finished: true, failed: true })
	})
})

describe('toRepliedMarker', () => {
	test.each([false, true])(
		'changes only the waiting list with finished=%s',
		finished => {
			const previous = {
				...PREVIOUS,
				finished,
				unthreadedBugs: 2,
				needsOwner: ['cleared', 'kept'],
			}
			const snapshot = structuredClone(previous)
			expect(
				toRepliedMarker(previous, {
					added: ['new', 'new', 'kept'],
					cleared: new Set(['cleared']),
				})
			).toEqual({ ...previous, needsOwner: ['kept', 'new'] })
			expect(previous).toEqual(snapshot)
		}
	)
	test('omits a fully cleared waiting list and keeps every review field', () => {
		expect(
			toRepliedMarker(
				{ ...PREVIOUS, unthreadedBugs: 3, needsOwner: ['cleared'] },
				{ added: [], cleared: new Set(['cleared']) }
			)
		).toEqual({ ...PREVIOUS, unthreadedBugs: 3 })
	})
	test('a legacy marker gains no full review fields', () => {
		expect(
			toRepliedMarker(SUMMARY_MARKER, { added: [], cleared: new Set() })
		).toEqual(SUMMARY_MARKER)
	})
	test('no earlier summary starts at zero runs without claiming a reviewed head', () => {
		expect(
			toRepliedMarker(undefined, { added: ['new'], cleared: new Set() })
		).toEqual({ v: MARKER_VERSION, runs: 0, needsOwner: ['new'] })
	})
})

describe('toJudgedMarker', () => {
	test('adds the held threads to the waiting list once, leaving the marker as it was', () => {
		const marker = { ...PREVIOUS, needsOwner: ['kept'] }
		const snapshot = structuredClone(marker)
		expect(toJudgedMarker(marker, ['held', 'kept'])).toEqual({
			...marker,
			needsOwner: ['kept', 'held'],
		})
		expect(marker).toEqual(snapshot)
	})
	test('returns the same marker when nothing is held', () => {
		expect(toJudgedMarker(PREVIOUS, [])).toBe(PREVIOUS)
	})
	test('holds threads on a marker that stored none', () => {
		expect(toJudgedMarker(PREVIOUS, ['held']).needsOwner).toEqual(['held'])
	})
})

/** A `review` answer entry of `run` naming comment `id`. */
function reviewEntry(run: number, id: number) {
	return {
		run,
		kind: 'review',
		ids: [{ id, at: '2026-01-01T12:00:00Z', digest: 'a'.repeat(16) }],
	} as const
}

describe('toReadMarker', () => {
	const marker = {
		...SUMMARY_MARKER,
		digest: 'review-digest',
		answers: reviewAnswers(1),
	} as const satisfies SummaryMarker

	test('keeps the digest and answers from the current identity', () => {
		expect(toReadMarker(marker, true)).toEqual(marker)
	})

	test('keeps only the review history from a previous identity', () => {
		expect(toReadMarker(marker, false)).toEqual(SUMMARY_MARKER)
	})
})

describe('summary command answers', () => {
	test('a full rating review carries command answers and its risk level', () => {
		const answers = [
			{
				run: 7,
				kind: 'review',
				ids: [{ id: 42, at: '2026-01-01T12:00:00Z', digest: 'a'.repeat(16) }],
			},
		] as const
		expect(
			toAnsweredMarker(
				{ v: 1, runs: 1 },
				{
					answers,
					rating: {
						status: 'rated',
						level: 'low',
						floors: [],
						reasons: [],
						reused: false,
					},
				}
			)
		).toMatchObject({ risk: 'low', answers })
	})
	test('an edited summary keeps the command answers it already carried', () => {
		expect(
			toAnsweredMarker(
				{ v: 1, runs: 2, answers: [reviewEntry(6, 41)] },
				{ answers: [reviewEntry(7, 42)] }
			).answers
		).toEqual([reviewEntry(6, 41), reviewEntry(7, 42)])
	})
	test('a 21st answer keeps the summary marker readable', () => {
		const marker = toAnsweredMarker(
			{ v: 1, runs: 21, answers: reviewAnswers(20) },
			{ answers: reviewAnswers(1, 21) }
		)
		expect(
			parseSummaryMarker(toMarkerComment('summary', marker))?.answers
		).toEqual(reviewAnswers(21))
	})
	test('a marker reads at the answer cap and not past it', () => {
		const marker = { v: 1, runs: 1, answers: reviewAnswers(MAX_ANSWER_ENTRIES) }
		expect(
			parseSummaryMarker(toMarkerComment('summary', marker))?.answers
		).toHaveLength(MAX_ANSWER_ENTRIES)
		expect(
			parseSummaryMarker(
				toMarkerComment('summary', {
					...marker,
					answers: reviewAnswers(MAX_ANSWER_ENTRIES + 1),
				})
			)
		).toBeUndefined()
	})
	test('answers at the cap with real-sized ids leave the summary text 15,000 characters of a GitHub body', () => {
		const answers = reviewAnswers(MAX_ANSWER_ENTRIES, 1, 12).map(entry => ({
			...entry,
			kind: 'run' as const,
			agent: 'a'.repeat(32),
		}))
		expect(
			toMarkerComment('summary', { v: 1, runs: 1, answers }).length
		).toBeLessThanOrEqual(65_536 - 15_000)
	})
})

describe('toHoldFlags', () => {
	test('flags an incomplete read and a marker that keeps the hold apart', () => {
		const held = { ...SUMMARY_MARKER, finished: false, failed: true }
		expect(toHoldFlags(false, SUMMARY_MARKER)).toEqual({})
		expect(toHoldFlags(true, SUMMARY_MARKER)).toEqual({ incomplete: true })
		expect(toHoldFlags(false, held)).toEqual({ held: true })
		// A finished run that failed an agent keeps no hold.
		expect(toHoldFlags(false, { ...held, finished: true })).toEqual({})
	})
})
