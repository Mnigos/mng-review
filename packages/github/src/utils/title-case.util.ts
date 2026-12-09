/** Short words that stay lower-case in title case unless they start it. */
const MINOR_WORDS = [
	'a',
	'an',
	'and',
	'as',
	'at',
	'but',
	'by',
	'for',
	'in',
	'nor',
	'of',
	'on',
	'or',
	'the',
	'to',
	'vs',
	'with',
] as const

/**
 * `text` in title case: every word starts upper-case except a minor word after the first, and the
 * rest of each word stays as written, so `PR hygiene` becomes `PR Hygiene` and `CI, env and
 * secrets` becomes `CI, Env and Secrets`.
 */
export function toTitleCase(text: string): string {
	return text
		.split(' ')
		.map((word, index) =>
			index > 0 && MINOR_WORDS.some(minor => minor === word)
				? word
				: `${word.charAt(0).toUpperCase()}${word.slice(1)}`
		)
		.join(' ')
}
