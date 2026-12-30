import type { CommandRun } from '@mng-review/github'
import type { RiskRunSettings } from '../infrastructure/risk-run.config'
import type { PullRequestEvent } from './shadow-run.types'

/**
 * What publishing trusts besides the outcome file: which engine posts, named in every marker, and
 * the pull request and head from the runner and the event, which the file's binding was checked
 * against.
 */
export interface PublishContext {
	readonly engineCommit: string | undefined
	readonly pullNumber: number
	readonly head: string
	/**
	 * The base branch the run reviewed against, from the event payload or a command's authorize job;
	 * a pull request into another branch by now gets no approval.
	 */
	readonly baseBranch: string
	/**
	 * The pull request as this job's own event payload gives it, or for a command as read again
	 * from the API, for the base rules' gates.
	 */
	readonly event: Pick<PullRequestEvent, 'action' | 'pr'>
	/** Set for a command run, from the job's trusted context; never from the outcome file. */
	readonly command?: CommandRun
	/** A reply schedule run, from the job's trusted trigger: only a replied outcome publishes. */
	readonly converse?: boolean
	/** The app's environment and the default branch; without them nothing is rated. */
	readonly risk?: RiskRunSettings
	/** The workflow run id; with a rating, every answer names the comments it handled. */
	readonly run?: number
	/** A dispatched converse's reply, answered in a resolved thread too. */
	readonly held?: number
}
