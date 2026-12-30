import type { RulesService } from '@mng-review/engine'
import { Effect } from 'effect'
import { toRiskSettings } from './publish-report.helper'
import type { PublishContext } from './publish-run.types'

/** No branch listed, with the reason in the job log: the status stays `pending` until it is fixed. */
const listNone = Effect.fn('statusBranches.listNone')(function* (
	reason: string
) {
	yield* Effect.logWarning(
		`mng-review: verdict.status_branches could not be read (${reason}), so a pull request into another branch than the default one gets no green status`
	)
	return []
})

/**
 * `verdict.status_branches` of the default branch, which the checkout fetched with the history; the
 * base branch's own list never counts, since that branch could name itself. A pull request into the
 * default branch needs none. A missing setting or rules that do not load list none and are logged.
 */
export const readStatusBranches = Effect.fn('statusBranches.read')(function* (
	rulesService: RulesService['Service'],
	context: PublishContext
) {
	const { defaultBranch } = toRiskSettings(context)
	if (defaultBranch === '')
		return yield* listNone('the default branch is not known')
	if (context.baseBranch === defaultBranch) return []
	return yield* rulesService.load(`refs/remotes/origin/${defaultBranch}`).pipe(
		Effect.map(rules => rules.config.verdict.status_branches),
		Effect.catch(error => listNone(error.message))
	)
})
