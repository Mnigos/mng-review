import { SEVERITIES } from '@mng-review/domain'
import { HOSTILE_TEXT } from '../../../shared/mocks/hostile-text.helper'
import { bug } from '../../../shared/mocks/publish-test.helper'
import { escapeMarkdown } from '../../../utils/markdown.util'
import {
	SEVERITY_MARKERS,
	UNVERIFIED_MARKER,
} from '../../publish/domain/publish.constants'
import { formatCheckSummary, toCheckName } from './check-run.formatter'

describe('toCheckName', () => {
	test.each([
		['pr-hygiene', 'PR hygiene', 'MNG Review - PR Hygiene'],
		['ci-secrets', 'CI, env and secrets', 'MNG Review - CI, Env and Secrets'],
		['reviewer', 'Main reviewer', 'MNG Review - Main Reviewer'],
		['data-store', 'data-store', 'MNG Review - Data Store'],
		['storage', 'storage', 'MNG Review - Storage'],
	])('%s titled %j is %j', (name, title, expected) => {
		expect(toCheckName({ name, title })).toBe(expected)
	})
})

describe('formatCheckSummary finding markers', () => {
	test.each(SEVERITIES)(
		'uses the shared %s marker for bugs and omits it for nits',
		severity => {
			const title = HOSTILE_TEXT
			const name = `${severity.charAt(0).toUpperCase()}${severity.slice(1)}`
			expect(formatCheckSummary([bug({ severity, title })])).toContain(
				`- ${SEVERITY_MARKERS[severity]} **${name}** \`src/store.ts:10\` ${escapeMarkdown(title)}`
			)
			const nit = formatCheckSummary([bug({ severity, title, kind: 'nit' })])
			expect(nit).toContain('- **Nit** ')
			for (const marker of [
				...Object.values(SEVERITY_MARKERS),
				UNVERIFIED_MARKER,
			])
				expect(nit).not.toContain(marker)
		}
	)
	test('uses the unverified marker with the rerated severity', () => {
		expect(
			formatCheckSummary([
				bug({
					severity: 'medium',
					validation: {
						status: 'unverified',
						severity: 'medium',
						reason: 'Unknown.',
						premise: 'A package retries.',
						evidence: [],
						model: 'model',
					},
				}),
			])
		).toContain(`${UNVERIFIED_MARKER} **Unverified, medium**`)
	})
})
