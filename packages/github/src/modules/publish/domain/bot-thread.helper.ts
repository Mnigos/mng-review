import { createHash } from 'node:crypto'
import { commitShaSchema } from '@mng-review/domain'
import type { ReviewReport } from '@mng-review/engine'
import { Schema } from 'effect'
import {
	type BotIdentity,
	isIdentity,
	isOwnedBot,
	toBotIdentity,
} from '../../../platform/bot-identity.helper'
import { RECENT_COMMENTS } from '../../../platform/github-api.constants'
import type {
	PullRequestComment,
	ReviewThread,
	ThreadComment,
} from '../../../platform/github-api.schema'
import type { GitHubApiError } from '../../../platform/github.errors'
import type { Verdict } from '../presentation/summary-comment.formatter'
import {
	hasBotMarker,
	parseFindingMarker,
	parseReplyMarker,
} from './publish-marker.parser'
import type { SummaryMarker } from './publish-marker.schema'
import { CLOSING_ACTIONS } from './publish.constants'
import type { BotThread, OwnerWaits } from './publish.types'
import { isOtherBase, type MarkedRun } from './summary-marker.helper'

/** The status GitHub answers when it refuses a comment's place, such as a line outside the diff. */
const UNPROCESSABLE_STATUS = 422
const isCommitSha = Schema.is(commitShaSchema)

/** A digest of a comment's whole text: two reads of one comment differ in it once someone edited it. */
export function toBodyDigest(body: string): string {
	return createHash('sha256').update(body).digest('hex')
}

/**
 * True when an owned bot wrote the comment and nobody but that same bot edited it since. An edit
 * by another bot, even an owned one, ends the ownership.
 */
export function isBotComment(
	comment: Pick<PullRequestComment, 'author' | 'editor'>,
	owned: readonly BotIdentity[]
): boolean {
	const { author, editor } = comment
	if (!(author && isOwnedBot(author, owned))) return false
	return editor === null || isIdentity(editor, toBotIdentity(author.login))
}

/** True when an owned bot's unedited comment among `comments` is a `needs-owner` answer. */
export function hasOwnerAnswer(
	comments: readonly ThreadComment[],
	owned: readonly BotIdentity[]
): boolean {
	return comments.some(
		comment =>
			isBotComment(comment, owned) &&
			parseReplyMarker(comment.body)?.action === 'needs-owner'
	)
}

/**
 * Ids of the review threads with an owned, unedited `needs-owner` answer among the latest comments
 * the read brought, whoever owns the first comment now: an edit to it ends the bot's ownership of
 * the thread, not of its answers.
 */
export function getOwnerAnswered(
	threads: readonly ReviewThread[],
	owned: readonly BotIdentity[]
): string[] {
	return threads
		.filter(thread => hasOwnerAnswer(thread.latest?.nodes ?? [], owned))
		.map(thread => thread.id)
}

/**
 * The threads whose `needs-owner` answer may sit before the latest comments the read brought: an
 * owned bot wrote the first comment, edited or not, as the bot answers only there; the thread has
 * more comments than the read brought and no answer among them; and it is not the bot's own nit
 * thread, which it never answers in.
 */
export function getUnreadOwnerThreads(
	threads: readonly ReviewThread[],
	owned: readonly BotIdentity[]
): ReviewThread[] {
	return threads.filter(thread => {
		const [first] = thread.comments.nodes
		if (!first?.author || !isOwnedBot(first.author, owned)) return false
		if (toBotThread(thread, owned)?.marker.kind === 'nit') return false
		return (
			thread.comments.totalCount > RECENT_COMMENTS &&
			!hasOwnerAnswer(thread.latest?.nodes ?? [], owned)
		)
	})
}

/**
 * The owner's threads when the whole-thread read failed: the answers among the latest comments the
 * read brought (`getOwnerAnswered`) are sent; every longer thread whose answer may sit before them
 * (`getUnreadOwnerThreads`) is held for this run only, and the next read that succeeds decides.
 */
export function getOwnerWaiting(
	threads: readonly ReviewThread[],
	owned: readonly BotIdentity[]
): OwnerWaits {
	return {
		sent: getOwnerAnswered(threads, owned),
		held: getUnreadOwnerThreads(threads, owned).map(thread => thread.id),
	}
}

/**
 * The head named by the thread's latest comment when that is an owned bot's `resolved` or `accepted`
 * reply, or `undefined`. An answer whose marker names no full SHA closes the thread all the same.
 * One decided on another base branch than `base` closes nothing here: it followed that branch's
 * rules, which may accept what this one sends to the owner. An answer older than its `base` closes.
 */
function getClosingCommit(
	thread: Pick<ReviewThread, 'comments'>,
	latest: ThreadComment | undefined,
	owned: readonly BotIdentity[],
	base: string | undefined
): string | undefined {
	if (
		thread.comments.totalCount <= 1 ||
		latest === undefined ||
		!isBotComment(latest, owned)
	)
		return undefined
	const marker = parseReplyMarker(latest.body)
	if (!(marker && CLOSING_ACTIONS.has(marker.action))) return undefined
	if (isOtherBase(marker, base)) return undefined
	return marker.commit
}

/** What a thread keeps of its latest comment: id, author, whether it ends with a marker, its digest. */
function toLatestFields(
	comment: ThreadComment
): Pick<
	BotThread,
	'latestCommentId' | 'latestAuthor' | 'latestMarked' | 'latestDigest'
> {
	const { author } = comment
	return {
		latestCommentId: comment.databaseId ?? undefined,
		latestAuthor: author
			? { type: author.__typename, login: author.login }
			: undefined,
		latestMarked: hasBotMarker(comment.body),
		latestDigest: toBodyDigest(comment.body),
	}
}

/**
 * The bot's thread with its marker, or `undefined` for anyone else's thread, an edited one or an
 * unmarked one. A thread whose latest comment is a `resolved` or `accepted` reply of any owned
 * identity counts as resolved: the bot's tokens cannot resolve threads (GitHub asks for
 * `contents: write`). With `base`, the pull request's base branch, only a reply decided on that
 * branch does; a reader that only looks for replies leaves it out.
 */
export function toBotThread(
	thread: ReviewThread,
	owned: readonly BotIdentity[],
	base?: string
): BotThread | undefined {
	const [first] = thread.comments.nodes
	if (!first || !isBotComment(first, owned)) return undefined
	const marker = parseFindingMarker(first.body)
	if (!marker) return undefined
	const onFile = thread.subjectType === 'FILE'
	const recent = thread.latest?.nodes ?? []
	const latest = recent.at(-1)
	const closing = getClosingCommit(thread, latest, owned, base)
	const closedByBot = closing !== undefined
	return {
		id: thread.id,
		resolved: thread.isResolved || closedByBot,
		closedByBot: closedByBot && !thread.isResolved,
		onFile,
		path: thread.path,
		line: onFile ? undefined : (thread.line ?? undefined),
		originalLine: onFile ? marker.line : (thread.originalLine ?? marker.line),
		commit: first.originalCommit?.oid,
		marker,
		replies: Math.max(0, thread.comments.totalCount - 1),
		...toLatestFields(latest ?? first),
		closedAt:
			closing !== undefined && isCommitSha(closing) ? closing : undefined,
		sentToOwner: hasOwnerAnswer(recent, owned),
		unsettled: getWindowUnsettled(thread, owned),
	}
}

/**
 * The newest answer `app` wrote among `comments` and nobody else edited: its comment ending with a
 * reply marker. Only the token's app counts, since a pull request's own workflow can post as the
 * job token.
 */
function getNewestAnswer(
	comments: readonly ThreadComment[],
	app: BotIdentity
): ThreadComment | undefined {
	return comments.findLast(
		comment =>
			isBotComment(comment, [app]) &&
			parseReplyMarker(comment.body) !== undefined
	)
}

/** The newest answer of `app` among `comments` when it carries `unsettled`. */
export function getUnsettledAnswer(
	comments: readonly ThreadComment[],
	app: BotIdentity
): ThreadComment | undefined {
	const answer = getNewestAnswer(comments, app)
	return answer && parseReplyMarker(answer.body)?.unsettled === true
		? answer
		: undefined
}

/** True when the newest answer of `app` among `comments` carries `unsettled`. */
export function isUnsettled(
	comments: readonly ThreadComment[],
	app: BotIdentity
): boolean {
	return getUnsettledAnswer(comments, app) !== undefined
}

/**
 * Whether the newest answer of the token's app (the first of `owned`) is unsettled, from the
 * latest comments the read brought; `undefined` when the thread is longer than its two windows and
 * the latest one holds no such answer.
 */
export function getWindowUnsettled(
	thread: Pick<ReviewThread, 'comments' | 'latest'>,
	owned: readonly BotIdentity[]
): boolean | undefined {
	const [app] = owned
	const latest = thread.latest?.nodes ?? []
	if (!app) return false
	if (getNewestAnswer(latest, app)) return isUnsettled(latest, app)
	return thread.comments.totalCount > latest.length + 1 ? undefined : false
}

/**
 * True for a bug thread that counts as open: unresolved, or resolved while the token app's newest
 * answer in it is unsettled or not known to be settled (`ThreadSettleService.resolveUnsettled`
 * reads the whole thread first, so only a failed read leaves it unknown).
 */
export function isOpenBug(
	thread: Pick<BotThread, 'resolved' | 'unsettled' | 'marker'>
): boolean {
	return (
		thread.marker.kind === 'bug' &&
		(!thread.resolved || thread.unsettled !== false)
	)
}

/** True for a refusal of the comment's place, the only failure after which another place is tried. */
export function isRefused(error: GitHubApiError): boolean {
	return error.status === UNPROCESSABLE_STATUS
}

/**
 * `needs owner` while a thread waits for the owner, whatever else is open; `needs fixes` while bug
 * threads are open. `incomplete` when nothing blocks but the run did not finish: an endpoint failure, the token
 * budget, or a finder that failed or stopped, so a run that reviewed nothing never reads as ready.
 */
export function getVerdict(
	report: ReviewReport,
	openBugs: number,
	finished: boolean = isFinished(report),
	waiting = 0
): Verdict {
	return getStandingVerdict(openBugs, finished, waiting)
}

/** The verdict from the counts alone, for a run that reviewed nothing, such as a reply-only run. */
export function getStandingVerdict(
	openBugs: number,
	finished: boolean,
	waiting: number
): Verdict {
	if (waiting > 0) return 'needs owner'
	if (openBugs > 0) return 'needs fixes'
	return finished ? 'ready' : 'incomplete'
}

/**
 * Whether the summary marker's last full review is known to have finished on this head and base
 * branch. A review against another base ran under other rules over another diff, and a marker older
 * than its `base` does not say, so neither ever backs a `success` or a cleared change request.
 */
export function isFinishedOn(
	marker: Pick<SummaryMarker, 'finished' | 'head' | 'base'> | undefined,
	head: string,
	base: string | undefined
): boolean {
	return (
		marker?.finished === true &&
		marker.head === head &&
		marker.base !== undefined &&
		marker.base === base
	)
}

/** The open bugs, finished flag and verdict of the summary's head after a reply-only run. */
export function toReplyStanding(
	marker: SummaryMarker,
	head: string,
	threadBugs: number,
	base: string | undefined
) {
	const onHead = marker.head === head
	const openBugs = threadBugs + (onHead ? (marker.unthreadedBugs ?? 0) : 0)
	const finished = isFinishedOn(marker, head, base)
	const waiting = marker.needsOwner?.length ?? 0
	return {
		openBugs,
		finished,
		verdict: getStandingVerdict(openBugs, finished, waiting),
	}
}

/** What a reply-only run judged of the summary's head (`toReplyStanding`). */
export type ReplyStanding = ReturnType<typeof toReplyStanding>

/** True when every finder answered: no endpoint failure, no budget stop, no agent that failed or stopped. */
export function isFinished(report: ReviewReport): boolean {
	return (
		!report.endpointError &&
		!report.incomplete &&
		report.agents.every(agent => agent.status === 'ok')
	)
}

/**
 * True when a full review finished on the run's head: this run when it stands for one, or for a
 * partial run the last full review when it was on the same head and base branch (`isFinishedOn`).
 * `marker` is the summary marker the run builds on or wrote; a partial run keeps its head, base and
 * finished flag as they were.
 */
export function isFullReview(
	report: ReviewReport,
	marker: Pick<SummaryMarker, 'finished' | 'head' | 'base'> | undefined,
	run: MarkedRun
): boolean {
	if (!run.partial) return isFinished(report)
	return isFinishedOn(marker, run.head, run.base)
}
