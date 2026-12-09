import { toTitleCase } from './title-case.util'

describe('toTitleCase', () => {
	test.each([
		['PR hygiene', 'PR Hygiene'],
		['CI, env and secrets', 'CI, Env and Secrets'],
		['Jobs, queues and locks', 'Jobs, Queues and Locks'],
		['and then some', 'And Then Some'],
		['storage', 'Storage'],
		['', ''],
	])('%j becomes %j', (text, expected) => {
		expect(toTitleCase(text)).toBe(expected)
	})
})
