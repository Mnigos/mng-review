import { agent, config, pr } from '../shared/mocks/domain-test.helper'
import { type ReviewBasis, toReviewDigest } from './review-digest.helper'

const rules = {
	config: config({ labels: { always_review: ['force-review'] } }),
	agents: [agent('storage', { when: { labels: ['storage'] } })],
	context: 'Repository conventions',
	memory: 'Earlier decisions',
	risk: { rubric: 'Risk policy', paths: ['.mng/RISK.md'] },
} as const satisfies ReviewBasis['rules']
const basis = {
	mergeBase: 'base',
	engineCommit: 'engine',
	pr: pr(),
	rules,
} as const satisfies ReviewBasis

describe('toReviewDigest', () => {
	test.each([
		['merge base', { mergeBase: 'new-base' }],
		['engine commit', { engineCommit: 'new-engine' }],
		['base branch', { pr: pr({ target: 'develop' }) }],
		['requested depth', { pr: pr({ depth: 'deep' }) }],
		['draft state', { pr: pr({ draft: true }) }],
		['config', { rules: { ...rules, config: config({ depth: 'deep' }) } }],
		[
			'agent',
			{
				rules: {
					...rules,
					agents: rules.agents.map(entry => ({
						...entry,
						instructions: 'Check writes only.',
					})),
				},
			},
		],
		['context', { rules: { ...rules, context: 'New conventions' } }],
		['memory', { rules: { ...rules, memory: 'New decision' } }],
		[
			'risk rubric',
			{
				rules: { ...rules, risk: { ...rules.risk, rubric: 'New risk policy' } },
			},
		],
		[
			'risk rubric path with the same text',
			{
				rules: {
					...rules,
					risk: { ...rules.risk, paths: ['.mng/policy/RISK.md'] },
				},
			},
		],
	] satisfies readonly (readonly [string, Partial<ReviewBasis>])[])(
		'changes with %s',
		(_name, override) => {
			expect(toReviewDigest({ ...basis, ...override })).not.toBe(
				toReviewDigest(basis)
			)
		}
	)

	test.each([
		['agent selection', 'storage'],
		['quick depth', rules.config.labels.depth.quick],
		['deep depth', rules.config.labels.depth.deep],
		['always review', 'force-review'],
	] as const)('changes with the %s label', (_name, label) => {
		expect(toReviewDigest({ ...basis, pr: pr({ labels: [label] }) })).not.toBe(
			toReviewDigest(basis)
		)
	})

	test('ignores label order and labels that do not affect the plan', () => {
		const { deep } = rules.config.labels.depth
		expect(
			toReviewDigest({
				...basis,
				pr: pr({ labels: [deep, 'ready', 'storage'] }),
			})
		).toBe(toReviewDigest({ ...basis, pr: pr({ labels: ['storage', deep] }) }))
	})

	test('ignores title and body changes', () => {
		expect(
			toReviewDigest({
				...basis,
				pr: pr({ title: 'Updated title', body: 'Updated body' }),
			})
		).toBe(toReviewDigest(basis))
	})

	test('ignores nested config key order', () => {
		const { quick, deep } = rules.config.labels.depth
		expect(
			toReviewDigest({
				...basis,
				rules: {
					...rules,
					config: {
						...rules.config,
						labels: { ...rules.config.labels, depth: { deep, quick } },
					},
				},
			})
		).toBe(toReviewDigest(basis))
	})
})
