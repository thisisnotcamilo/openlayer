// Usage, on the host as a user with sudo rights and Docker:
//   bun scripts/openlayer-egress/runtime-audit.ts --out <dir> [--minutes <n>]   capture, then audit
//   bun scripts/openlayer-egress/runtime-audit.ts --out <dir> --pcap <file>     audit an existing capture
// Captures what the instances on lxdbr0 (the openlayer VM) send: every DNS query and answer, TCP SYN,
// UDP packet and TLS ClientHello. Ctrl-C or SIGTERM ends the capture early. Every name the VM asks
// for or names in SNI must be allowed by the code egress policy (audit.ts) or be a VM system host
// (apt repositories, Let's Encrypt), must not be excluded for the VM (api.anthropic.com),
// and must not look like a vendor. Every destination address
// must be own infrastructure, a Tailscale DERP relay or WireGuard peer, or an address that an allowed
// name resolved to earlier in the capture. Writes vm.pcap, events.tsv and summary.md to <dir> and
// exits 1 on any violation. The bridge subnet and gateway and the LAN come from deploy/instance.env.
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

import { readInstanceEnv } from '../../deploy/instance-env'
import { ruleFor } from './audit'

const BRIDGE = 'lxdbr0'
const TAILNET_NETWORK = '100.64.0.0/10'
const WIREGUARD_PORT = 41641
const TSHARK_IMAGE = 'openlayer-tshark:local'

/** Hosts the VM's operating system needs, on top of the application allowlist in audit.ts. */
export const VM_SYSTEM_HOSTS: Record<string, string> = {
	'archive.ubuntu.com': 'Ubuntu archive',
	'security.ubuntu.com': 'Ubuntu security',
	'download.docker.com': 'Docker apt repository',
	'pkgs.tailscale.com': 'Tailscale apt repository',
	'acme-v02.api.letsencrypt.org': 'tailscaled renews the serve certificate',
}

/** Allowed in the code policy because agent hosts use them, but never from the VM. */
export const VM_EXCLUDED_HOSTS: Record<string, string> = {
	'api.anthropic.com': 'the API runs without an Anthropic key',
}

/** Checked even when a name would otherwise pass: these must never appear at all. */
export const VENDOR_NAME =
	/humanlayer|workos|authkit|posthog|sentry|stripe|statsig|datadog|segment\.(io|com)|amplitude|mixpanel|npmjs|yarnpkg|registry\.npm|vercel|min\.io|electric-sql|checkpoint|resend|slack|atlassian|logo\.dev|googleapis|gstatic|fireworks|openrouter|log\.tailscale|logtail|motd\.ubuntu|snapcraft|fwupd|popcon|daisy\.ubuntu|esm\.ubuntu|livepatch|landscape|metrics\.ubuntu/i

export interface CaptureEvent {
	readonly time: number
	readonly src: string
	readonly dst: string
	readonly protocol: 'tcp' | 'udp' | 'other'
	readonly srcPort: number | null
	readonly dstPort: number | null
	readonly syn: boolean
	readonly dnsResponse: boolean | null
	readonly dnsName: string | null
	readonly dnsAddresses: ReadonlyArray<string>
	readonly sni: string | null
}

export interface Destination {
	readonly key: string
	readonly firstSeen: number
	count: number
	readonly verdict: 'ok' | 'violation'
	readonly reason: string
}

export interface AuditContext {
	/** lxdbr0: the instances send from its subnet, the host owns its gateway address. */
	readonly bridge: { readonly subnet: string; readonly gateway: string }
	readonly isOwn: (address: string) => boolean
	readonly derpRelays: ReadonlySet<string>
}

export function nameVerdict(rawName: string): { ok: boolean; reason: string } {
	const name = rawName.toLowerCase().replace(/\.$/, '')
	if (VENDOR_NAME.test(name)) return { ok: false, reason: 'vendor name' }
	if (name.endsWith('.lxd') || name === 'lxd' || name.endsWith('.arpa')) return { ok: true, reason: 'local name' }
	const excluded = VM_EXCLUDED_HOSTS[name]
	if (excluded) return { ok: false, reason: excluded }
	const rule = ruleFor(name)
	if (rule?.verdict === 'allowed') return { ok: true, reason: rule.reason }
	for (const [host, reason] of Object.entries(VM_SYSTEM_HOSTS)) {
		if (name === host || name.endsWith(`.${host}`)) return { ok: true, reason }
	}
	return {
		ok: false,
		reason: rule ? `${rule.verdict} in audit.ts, not an egress destination` : 'not on the allowlist',
	}
}

function ipv4ToNumber(address: string): number | null {
	const parts = address.split('.').map(Number)
	if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return null
	return ((parts[0]! << 24) | (parts[1]! << 16) | (parts[2]! << 8) | parts[3]!) >>> 0
}

export function inNetwork(address: string, cidr: string): boolean {
	const [base, bits] = cidr.split('/')
	const value = ipv4ToNumber(address)
	const network = ipv4ToNumber(base!)
	if (value === null || network === null) return false
	const mask = Number(bits) === 0 ? 0 : (0xffffffff << (32 - Number(bits))) >>> 0
	return (value & mask) === (network & mask)
}

/** Every event becomes one destination entry; DNS answers seen earlier name the addresses after them. */
export function auditEvents(events: ReadonlyArray<CaptureEvent>, context: AuditContext): Destination[] {
	const destinations = new Map<string, Destination>()
	const nameOfAddress = new Map<string, string>()
	const note = (key: string, time: number, ok: boolean, reason: string) => {
		const existing = destinations.get(key)
		if (existing) existing.count += 1
		else destinations.set(key, { key, firstSeen: time, count: 1, verdict: ok ? 'ok' : 'violation', reason })
	}
	// The host owns the gateway address and answers DNS from it; only instances send from the rest.
	const fromInstance = (address: string) =>
		address !== context.bridge.gateway && inNetwork(address, context.bridge.subnet)

	for (const event of [...events].sort((a, b) => a.time - b.time)) {
		if (event.dnsName !== null && event.dnsResponse === true) {
			for (const address of event.dnsAddresses) nameOfAddress.set(address, event.dnsName.toLowerCase())
		}
		if (!fromInstance(event.src)) continue
		if (event.dnsName !== null && event.dnsResponse === false) {
			const { ok, reason } = nameVerdict(event.dnsName)
			note(`dns ${event.dnsName.toLowerCase()}`, event.time, ok, reason)
		}
		if (event.sni !== null) {
			const { ok, reason } = nameVerdict(event.sni)
			note(`sni ${event.sni.toLowerCase()}`, event.time, ok, reason)
		}
		const opensFlow = event.protocol === 'udp' || (event.protocol === 'tcp' && event.syn)
		if (!opensFlow) continue
		const target = `${event.protocol} ${event.dst}:${event.dstPort ?? ''}`
		if (context.isOwn(event.dst)) note(target, event.time, true, 'own infrastructure')
		else if (inNetwork(event.dst, '224.0.0.0/4') || event.dst === '255.255.255.255')
			note(target, event.time, true, 'local multicast or broadcast; never routed off the bridge')
		else if (context.derpRelays.has(event.dst)) note(target, event.time, true, 'Tailscale DERP relay')
		else if (event.protocol === 'udp' && event.srcPort === WIREGUARD_PORT)
			note(`udp wireguard-peer ${event.dst}`, event.time, true, 'Tailscale WireGuard to a tailnet peer')
		else {
			const name = nameOfAddress.get(event.dst)
			if (name === undefined) note(target, event.time, false, 'address no allowed name resolved to')
			else {
				const { ok, reason } = nameVerdict(name)
				note(`${target} (${name})`, event.time, ok, reason)
			}
		}
	}
	return [...destinations.values()].sort((a, b) => a.key.localeCompare(b.key))
}

const FIELDS = [
	'frame.time_epoch',
	'ip.src',
	'ip.dst',
	'ip.proto',
	'tcp.srcport',
	'tcp.dstport',
	'udp.srcport',
	'udp.dstport',
	'tcp.flags.syn',
	'tcp.flags.ack',
	'dns.flags.response',
	'dns.qry.name',
	'dns.a',
	'tls.handshake.extensions_server_name',
] as const

export function parseEvents(tsv: string): CaptureEvent[] {
	const flag = (value: string | undefined) => value === '1' || value === 'True' || value === 'true'
	const port = (value: string | undefined) => (value ? Number(value) : null)
	return tsv
		.split('\n')
		.filter((line) => line.trim() !== '')
		.map((line) => {
			const [time, src, dst, proto, tcpSrc, tcpDst, udpSrc, udpDst, syn, ack, dnsResponse, dnsName, dnsA, sni] =
				line.split('\t')
			const protocol = proto === '6' ? 'tcp' : proto === '17' ? 'udp' : 'other'
			return {
				time: Number(time),
				src: src ?? '',
				dst: dst ?? '',
				protocol,
				srcPort: protocol === 'tcp' ? port(tcpSrc) : port(udpSrc),
				dstPort: protocol === 'tcp' ? port(tcpDst) : port(udpDst),
				syn: flag(syn) && !flag(ack),
				dnsResponse: dnsName ? flag(dnsResponse) : null,
				dnsName: dnsName ? dnsName.split(',')[0]! : null,
				dnsAddresses: dnsA ? dnsA.split(',') : [],
				sni: sni || null,
			} satisfies CaptureEvent
		})
}

function run(command: string, args: ReadonlyArray<string>, input?: string): string {
	const result = spawnSync(command, args, { encoding: 'utf8', input, maxBuffer: 1 << 30 })
	if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed: ${result.stderr}`)
	return result.stdout
}

async function capture(pcap: string, minutes: number, bridgeSubnet: string): Promise<void> {
	// DNS both ways, and from the bridge: TCP SYNs, all UDP, TLS ClientHellos (handshake type 22, 0x16).
	const filter = `port 53 or (src net ${bridgeSubnet} and ((tcp[tcpflags] & (tcp-syn|tcp-ack) == tcp-syn) or udp or (tcp[((tcp[12]&0xf0)>>2)] = 0x16)))`
	const tcpdump = spawn('sudo', ['tcpdump', '-i', BRIDGE, '-nn', '-U', '-s', '0', '-w', pcap, filter], {
		stdio: ['ignore', 'inherit', 'inherit'],
	})
	// sudo keeps the caller as its real user, so the caller may signal it, and sudo relays the signal.
	const stop = () => tcpdump.kill('SIGINT')
	const timer = setTimeout(stop, minutes * 60_000)
	process.once('SIGINT', stop)
	process.once('SIGTERM', stop)
	console.log(`capturing on ${BRIDGE} for up to ${minutes} min into ${pcap}; Ctrl-C ends it early`)
	await new Promise((done) => tcpdump.once('exit', done))
	clearTimeout(timer)
}

function extractEvents(pcap: string): string {
	if (spawnSync('docker', ['image', 'inspect', TSHARK_IMAGE], { stdio: 'ignore' }).status !== 0) {
		run('docker', ['build', '-q', '-t', TSHARK_IMAGE, '-'], 'FROM alpine:3.22\nRUN apk add --no-cache tshark\n')
	}
	const fieldArgs = FIELDS.flatMap((field) => ['-e', field])
	return run('docker', [
		'run',
		'--rm',
		'--network',
		'none',
		'-v',
		`${dirname(pcap)}:/capture:ro`,
		TSHARK_IMAGE,
		'tshark',
		'-n',
		'-r',
		`/capture/${basename(pcap)}`,
		'-T',
		'fields',
		'-E',
		'separator=/t',
		'-E',
		'occurrence=a',
		'-E',
		'aggregator=,',
		...fieldArgs,
	])
}

async function auditContext(network: Network): Promise<AuditContext> {
	const response = await fetch('https://controlplane.tailscale.com/derpmap/default')
	if (!response.ok) throw new Error(`derp map: HTTP ${response.status}`)
	const derpMap = (await response.json()) as { Regions: Record<string, { Nodes: Array<{ IPv4?: string }> }> }
	const derpRelays = new Set(
		Object.values(derpMap.Regions).flatMap((region) =>
			region.Nodes.flatMap((node) => (node.IPv4 ? [node.IPv4] : [])),
		),
	)
	// The host's own addresses (Docker bridges, tailscale0) are where tailscaled reaches the host itself.
	const local = JSON.parse(run('ip', ['-j', '-4', 'addr'])) as Array<{ addr_info: Array<{ local: string }> }>
	const hostAddresses = new Set(local.flatMap((link) => link.addr_info.map((info) => info.local)))
	const ownNetworks = [network.OPENLAYER_BRIDGE_SUBNET, network.OPENLAYER_LAN_CIDR, TAILNET_NETWORK]
	return {
		bridge: { subnet: network.OPENLAYER_BRIDGE_SUBNET, gateway: network.OPENLAYER_BRIDGE_ADDRESS },
		isOwn: (address) => hostAddresses.has(address) || ownNetworks.some((cidr) => inNetwork(address, cidr)),
		derpRelays,
	}
}

function summary(destinations: ReadonlyArray<Destination>, events: number, window: string): string {
	const violations = destinations.filter((destination) => destination.verdict === 'violation')
	const row = (d: Destination) =>
		`| ${d.verdict === 'ok' ? 'ok' : 'VIOLATION'} | \`${d.key}\` | ${new Date(d.firstSeen * 1000).toISOString()} | ${d.count} | ${d.reason} |`
	return [
		`# Runtime egress audit`,
		'',
		`Window: ${window}. Packets analysed: ${events}. Destinations: ${destinations.length}. Violations: ${violations.length}.`,
		'',
		'| Verdict | Destination | First seen (UTC) | Packets | Reason |',
		'| --- | --- | --- | --- | --- |',
		...destinations.map(row),
		'',
	].join('\n')
}

const NETWORK_KEYS = ['OPENLAYER_BRIDGE_SUBNET', 'OPENLAYER_BRIDGE_ADDRESS', 'OPENLAYER_LAN_CIDR'] as const
type Network = Record<(typeof NETWORK_KEYS)[number], string>

async function main(): Promise<number> {
	const { values } = parseArgs({
		options: { out: { type: 'string' }, minutes: { type: 'string' }, pcap: { type: 'string' } },
	})
	if (!values.out) throw new Error('--out <dir> is required')
	const out = resolve(values.out)
	mkdirSync(out, { recursive: true })
	const pcap = values.pcap ? resolve(values.pcap) : `${out}/vm.pcap`
	const started = new Date()
	const network = readInstanceEnv(join(import.meta.dirname, '../..'), NETWORK_KEYS)
	if (!values.pcap) await capture(pcap, Number(values.minutes ?? '30'), network.OPENLAYER_BRIDGE_SUBNET)
	if (!existsSync(pcap)) throw new Error(`no capture at ${pcap}`)
	const tsv = extractEvents(pcap)
	writeFileSync(`${out}/events.tsv`, tsv)
	const events = parseEvents(tsv)
	const destinations = auditEvents(events, await auditContext(network))
	const first = events[0]?.time
	const last = events.at(-1)?.time
	const window = values.pcap
		? `${first ? new Date(first * 1000).toISOString() : '?'} to ${last ? new Date(last * 1000).toISOString() : '?'}`
		: `${started.toISOString()} to ${new Date().toISOString()}`
	const report = summary(destinations, events.length, window)
	writeFileSync(`${out}/summary.md`, report)
	console.log(report)
	return destinations.some((destination) => destination.verdict === 'violation') ? 1 : 0
}

if (import.meta.main) process.exit(await main())
