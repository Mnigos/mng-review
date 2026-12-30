import type { DeclaredAgent } from '../agents/agent.types'
import type { ReviewConfig } from '../config/review-config.schema'
import type { PullRequestInfo } from '../routing/routing.types'
import { toJsonDigest } from '../utils/digest.util'

const REVIEW_DIGEST_LENGTH = 16

/** What decides how a head is reviewed, besides the head itself. */
export interface ReviewBasis {
	/** The merge base the diff starts from. */
	readonly mergeBase: string
	readonly engineCommit: string
	readonly pr: Pick<PullRequestInfo, 'labels' | 'target' | 'depth' | 'draft'>
	/** The rules at the base commit, imports expanded. */
	readonly rules: {
		readonly config: ReviewConfig
		readonly agents: readonly DeclaredAgent[]
		readonly context?: string
		readonly memory?: string
		readonly risk?: {
			readonly rubric: string
			readonly paths: readonly string[]
		}
	}
}

/** The labels that can change a plan: an agent's `when.labels`, the depth labels, `always_review`. */
function getPlanLabels({ rules, pr }: ReviewBasis): readonly string[] {
	const { always_review, depth } = rules.config.labels
	const named = new Set([
		...rules.agents.flatMap(agent => agent.frontMatter.when.labels),
		...always_review,
		depth.quick,
		depth.deep,
	])
	return pr.labels.filter(label => named.has(label)).toSorted()
}

/**
 * Names how a head was reviewed: two runs on one head with the same digest see the same diff under
 * the same rules, engine, base branch, requested depth and labels that matter to the plan. A draft
 * counts apart, since its review never approves. Any other label, such as one that only starts a
 * review, leaves the digest alone.
 */
export function toReviewDigest(basis: ReviewBasis): string {
	const { mergeBase, engineCommit, pr, rules } = basis
	return toJsonDigest([
		mergeBase,
		engineCommit,
		pr.target ?? null,
		pr.depth ?? null,
		pr.draft,
		getPlanLabels(basis),
		rules.config,
		rules.agents,
		rules.context ?? null,
		rules.memory ?? null,
		rules.risk ?? null,
	]).slice(0, REVIEW_DIGEST_LENGTH)
}
