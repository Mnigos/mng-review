import { Context, Effect } from 'effect'
import type { PullRequest } from './github-api.schema'

/**
 * The branches besides the default one whose pull requests may turn the `MNG Review` status green:
 * `verdict.status_branches` of the default branch's rules, never of a pull request's own base,
 * which could name itself. Unprovided, none.
 */
export const StatusBranches = Context.Reference<readonly string[]>(
	'mng-review/StatusBranches',
	{ defaultValue: () => [] }
)

/** Provides `verdict.status_branches` as the default branch's rules list it. */
export function provideStatusBranches(branches: readonly string[]) {
	return <TValue, TError, TContext>(
		effect: Effect.Effect<TValue, TError, TContext>
	) => Effect.provideService(effect, StatusBranches, branches)
}

/** Whether a pull request into `base` may turn the status green. */
export const isStatusBranch = Effect.fn('isStatusBranch')(function* (
	base: PullRequest['base']
) {
	if (base.ref === base.repo.default_branch) return true
	return (yield* StatusBranches).includes(base.ref)
})
