import { describe, expect, test } from 'vitest'

import { type AuditContext, auditEvents, type CaptureEvent, parseEvents } from './runtime-audit'

const VM = '10.0.100.170'
const DNS = '10.0.100.1'
const context: AuditContext = {
	bridge: { subnet: '10.0.100.0/24', gateway: DNS },
	isOwn: (address) => address.startsWith('10.0.100.') || address.startsWith('192.168.1.'),
	derpRelays: new Set(['192.200.0.111']),
}

const event = (overrides: Partial<CaptureEvent>): CaptureEvent => ({
	time: 1,
	src: VM,
	dst: '203.0.113.9',
	protocol: 'tcp',
	srcPort: 40000,
	dstPort: 443,
	syn: true,
	dnsResponse: null,
	dnsName: null,
	dnsAddresses: [],
	sni: null,
	...overrides,
})
const query = (time: number, name: string) =>
	event({ time, dst: DNS, protocol: 'udp', dstPort: 53, syn: false, dnsResponse: false, dnsName: name })
const answer = (time: number, name: string, address: string) =>
	event({
		time,
		src: DNS,
		dst: VM,
		protocol: 'udp',
		srcPort: 53,
		syn: false,
		dnsResponse: true,
		dnsName: name,
		dnsAddresses: [address],
	})
// The DNS query packets themselves are an own-infrastructure flow to the host; the tests look past it.
const verdicts = (events: CaptureEvent[]) =>
	Object.fromEntries(
		auditEvents(events, context)
			.filter((d) => d.key !== `udp ${DNS}:53`)
			.map((d) => [d.key, d.verdict]),
	)

describe('auditEvents', () => {
	test('a connection to an address an allowed name resolved to passes', () => {
		// Given the VM resolves api.github.com and then connects to the answer
		const result = verdicts([
			query(1, 'api.github.com'),
			answer(2, 'api.github.com', '140.82.112.6'),
			event({ time: 3, dst: '140.82.112.6', sni: 'api.github.com' }),
		])
		// Then the query, the SNI and the connection are all allowed
		expect(result).toEqual({
			'dns api.github.com': 'ok',
			'sni api.github.com': 'ok',
			'tcp 140.82.112.6:443 (api.github.com)': 'ok',
		})
	})

	test('the VM contacting Anthropic is a violation, although agent hosts may', () => {
		// Given the API runs without an Anthropic key and the VM still resolves and dials Anthropic
		const result = verdicts([
			query(1, 'api.anthropic.com'),
			answer(2, 'api.anthropic.com', '160.79.104.10'),
			event({ time: 3, dst: '160.79.104.10', sni: 'api.anthropic.com' }),
		])
		// Then the query, the SNI and the connection are all violations
		expect(result).toEqual({
			'dns api.anthropic.com': 'violation',
			'sni api.anthropic.com': 'violation',
			'tcp 160.79.104.10:443 (api.anthropic.com)': 'violation',
		})
	})

	test('a vendor name fails even when the code policy would allow its suffix', () => {
		// Given tailscaled asks for its log upload host, which sits under an allowed Tailscale domain
		const result = verdicts([query(1, 'log.tailscale.com'), query(2, 'us.i.posthog.com')])
		// Then both queries are violations
		expect(result).toEqual({ 'dns log.tailscale.com': 'violation', 'dns us.i.posthog.com': 'violation' })
	})

	test('a connection to an address no allowed name resolved to fails', () => {
		// Given a hard-coded address and an address learned from a denied name
		const result = verdicts([
			event({ time: 1, dst: '1.1.1.1' }),
			answer(2, 'example.com', '93.184.215.14'),
			event({ time: 3, dst: '93.184.215.14' }),
		])
		// Then both connections are violations
		expect(result).toEqual({
			'tcp 1.1.1.1:443': 'violation',
			'tcp 93.184.215.14:443 (example.com)': 'violation',
		})
	})

	test('an answer after the connection does not name it', () => {
		// Given the VM connects first and the answer for that address arrives later
		const result = verdicts([event({ time: 1, dst: '140.82.112.6' }), answer(2, 'api.github.com', '140.82.112.6')])
		// Then the connection has no allowed name
		expect(result).toEqual({ 'tcp 140.82.112.6:443': 'violation' })
	})

	test('VM system hosts, own infrastructure, DERP relays, WireGuard peers and local multicast pass', () => {
		const result = verdicts([
			query(1, 'archive.ubuntu.com'),
			query(2, 'acme-v02.api.letsencrypt.org'),
			event({ time: 3, dst: '192.168.1.3', protocol: 'udp', dstPort: 41641, syn: false }),
			event({ time: 4, dst: '192.200.0.111' }),
			event({ time: 5, dst: '181.47.66.55', protocol: 'udp', srcPort: 41641, dstPort: 1030, syn: false }),
			event({ time: 6, dst: '239.255.255.250', protocol: 'udp', dstPort: 1900, syn: false }),
		])
		expect(Object.values(result).every((verdict) => verdict === 'ok')).toBe(true)
		expect(Object.keys(result)).toHaveLength(6)
	})

	test('a name that is only inert in the code policy is not an egress destination', () => {
		// Given the VM asks for a host that appears in shipped text but is never meant to be contacted
		expect(verdicts([query(1, 'react.dev')])).toEqual({ 'dns react.dev': 'violation' })
	})
})

describe('parseEvents', () => {
	test('reads a tshark row with several answers and keeps SYN-ACKs from opening flows', () => {
		const tsv = [
			`1.5\t${DNS}\t${VM}\t17\t\t\t53\t40000\t\t\t1\tgithub.com\t140.82.112.3,140.82.112.4\t`,
			`1.6\t${VM}\t140.82.112.3\t6\t40001\t443\t\t\t1\t1\t\t\t\t`,
		].join('\n')
		const [dnsAnswer, synAck] = parseEvents(tsv)
		expect(dnsAnswer).toMatchObject({
			dnsResponse: true,
			dnsName: 'github.com',
			dnsAddresses: ['140.82.112.3', '140.82.112.4'],
		})
		expect(synAck).toMatchObject({ protocol: 'tcp', dstPort: 443, syn: false })
	})
})
