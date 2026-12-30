import { createHash } from 'node:crypto'
import { Predicate } from 'effect'

/** The sha256 of `text` as lowercase hex. */
export function toSha256(text: string): string {
	return createHash('sha256').update(text).digest('hex')
}

/** Objects with their keys sorted, so two equal values serialize the same in any key order. */
function toSortedKeys(_key: string, value: unknown): unknown {
	if (!Predicate.isObject(value) || Array.isArray(value)) return value
	return Object.fromEntries(
		Object.entries(value).toSorted(([first], [second]) =>
			first < second ? -1 : 1
		)
	)
}

/** The sha256 of a value's JSON with every object's keys sorted. */
export function toJsonDigest(value: unknown): string {
	return toSha256(JSON.stringify(value, toSortedKeys))
}
