import { DEFAULT_PRESET, type ReviewConfig } from '@mng-review/domain'
import {
	FORK_REASON,
	getGateReason,
	getRunLimitReason,
} from './run-gate.helper'
import type { PriorRun, PullRequestEvent } from './shadow-run.types'

const EVENT = {
	action: 'synchronize',
	pr: { labels: [], draft: false, fork: false, trigger: 'auto' },
} as const satisfies Pick<PullRequestEvent, 'action' | 'pr'>
const CONFIG = {
	...DEFAULT_PRESET,
	skip: { ...DEFAULT_PRESET.skip, labels: ['skip-review'] },
} as const satisfies ReviewConfig
const PRIOR = {
	runs: CONFIG.limits.max_runs_per_pr,
	head: 'previous-head',
} as const satisfies PriorRun
const LIMIT_REASON = `run limit reached: ${PRIOR.runs} of ${CONFIG.limits.max_runs_per_pr} runs on this pull request; a manual command still runs`

interface GateCase {
	readonly name: string
	readonly pr?: Partial<PullRequestEvent['pr']>
	readonly config?: ReviewConfig
	readonly reason?: string
}

describe('getGateReason', () => {
	test.each([
		{
			name: 'a fork is blocked even when skip.forks is false',
			pr: { fork: true },
			config: { ...CONFIG, skip: { ...CONFIG.skip, forks: false } },
			reason: FORK_REASON,
		},
		{
			name: 'a fork wins over draft and labels',
			pr: {
				fork: true,
				draft: true,
				labels: ['skip-review', ...CONFIG.labels.always_review],
				trigger: 'manual',
			},
			reason: FORK_REASON,
		},
		{
			name: 'a draft is blocked when skip.drafts is true',
			pr: { draft: true },
			reason: 'draft pull request (skip.drafts)',
		},
		{
			name: 'a draft goes on when skip.drafts is false',
			pr: { draft: true },
			config: { ...CONFIG, skip: { ...CONFIG.skip, drafts: false } },
		},
		{
			name: 'a skip label is blocked',
			pr: { labels: ['skip-review'] },
			reason: 'label skip-review is in skip.labels',
		},
		{
			name: 'an always_review label overrides draft and skip labels',
			pr: {
				draft: true,
				labels: ['skip-review', ...CONFIG.labels.always_review],
			},
		},
		{
			name: 'a manual trigger still obeys skip rules',
			pr: { trigger: 'manual', labels: ['skip-review'] },
			reason: 'label skip-review is in skip.labels',
		},
		{
			name: 'a draft with an immediate label still obeys skip rules',
			pr: { draft: true, labels: ['ready'] },
			reason: 'draft pull request (skip.drafts)',
		},
		{ name: 'a normal pull request goes on' },
	] satisfies readonly GateCase[])('$name', (scenario: GateCase) => {
		expect(
			getGateReason(
				{
					pr: { ...EVENT.pr, ...scenario.pr },
				},
				scenario.config ?? CONFIG
			)
		).toBe(scenario.reason)
	})
})

interface LimitCase extends Omit<GateCase, 'config'> {
	readonly action?: string
	readonly prior: PriorRun
}

describe('getRunLimitReason', () => {
	test.each([
		{
			name: 'the run limit blocks at the configured count',
			prior: PRIOR,
			reason: LIMIT_REASON,
		},
		{
			name: 'an always_review label does not bypass the run limit',
			pr: { labels: CONFIG.labels.always_review },
			prior: PRIOR,
			reason: LIMIT_REASON,
		},
		{
			name: 'ready_for_review is exempt from the run limit',
			action: 'ready_for_review',
			prior: PRIOR,
		},
		{
			name: 'an immediate label event is exempt from the run limit',
			action: 'labeled',
			prior: PRIOR,
		},
		{
			name: 'a push to a different base than the reviewed one is exempt',
			pr: { target: 'develop' },
			prior: { ...PRIOR, base: 'main' },
		},
		{
			name: 'a push on the same base remains limited',
			pr: { target: 'main' },
			prior: { ...PRIOR, base: 'main' },
			reason: LIMIT_REASON,
		},
		{
			name: 'a legacy marker without a base keeps the limit on a push',
			pr: { target: 'develop' },
			prior: PRIOR,
			reason: LIMIT_REASON,
		},
		{
			name: 'a manual trigger is exempt from the run limit',
			pr: { trigger: 'manual' },
			prior: PRIOR,
		},
		{
			name: 'a pull request below the run limit goes on',
			prior: { ...PRIOR, runs: PRIOR.runs - 1 },
		},
	] satisfies readonly LimitCase[])('$name', (scenario: LimitCase) => {
		expect(
			getRunLimitReason(scenario.prior, CONFIG.limits.max_runs_per_pr, {
				action: scenario.action ?? EVENT.action,
				pr: { ...EVENT.pr, ...scenario.pr },
			})
		).toBe(scenario.reason)
	})
})
