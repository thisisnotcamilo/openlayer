export type TimingKind = 'first_frame' | 'key_to_frame' | 'live_to_frame' | 'session_readable'

/** The binary's timing log (`apps/openlayer-tui/src/timing.rs`): one `{"kind","ms"}` per line. */
export function parseTimingLog(text: string): { kind: TimingKind; ms: number }[] {
	return text
		.split('\n')
		.filter((line) => line.trim() !== '')
		.map((line) => JSON.parse(line) as { kind: TimingKind; ms: number })
}

/** Nearest rank: the smallest sample with at least `p` percent of the samples at or below it. */
export function percentile(samples: number[], p: number): number {
	if (samples.length === 0) throw new Error('percentile of no samples')
	const sorted = [...samples].sort((a, b) => a - b)
	const rank = Math.max(1, Math.ceil((p / 100) * sorted.length))
	return sorted[rank - 1] as number
}

/**
 * Peak resident set size in MB from `/usr/bin/time`: macOS `-l` prints bytes, GNU `-v` prints
 * kilobytes, and their labels differ.
 */
export function peakRssMb(timeOutput: string): number {
	const mac = /^\s*(\d+)\s+maximum resident set size/mu.exec(timeOutput)
	if (mac?.[1]) return Number(mac[1]) / 1024 / 1024
	const gnu = /Maximum resident set size \(kbytes\):\s*(\d+)/u.exec(timeOutput)
	if (gnu?.[1]) return Number(gnu[1]) / 1024
	throw new Error(`no peak RSS in /usr/bin/time output:\n${timeOutput}`)
}

export type Gate = { label: string; value: number; budget: number }

export type Verdict = {
	budget: string
	/** What one sample is, and how many were taken after warm-up. */
	sample: string
	count: number
	median: number
	min: number
	max: number
	gates: Gate[]
	pass: boolean
}

export function verdict(budget: string, sample: string, samples: number[], gates: Omit<Gate, 'value'>[]): Verdict {
	const value = (label: string) => {
		if (label === 'max') return Math.max(...samples)
		const p = /^p(\d+)$/u.exec(label)
		if (!p?.[1]) throw new Error(`unknown gate ${label}`)
		return percentile(samples, Number(p[1]))
	}
	const measured = gates.map((gate) => ({ ...gate, value: value(gate.label) }))
	return {
		budget,
		sample,
		count: samples.length,
		median: percentile(samples, 50),
		min: Math.min(...samples),
		max: Math.max(...samples),
		gates: measured,
		pass: measured.every((gate) => gate.value <= gate.budget),
	}
}

export function formatVerdict(v: Verdict, unit = 'ms'): string {
	const n = (x: number) => `${x.toFixed(1)} ${unit}`
	const gates = v.gates.map((g) => `${g.label} ${n(g.value)} (budget ${n(g.budget)})`).join(', ')
	return [
		`${v.pass ? 'PASS' : 'FAIL'} ${v.budget}: ${gates}`,
		`  median ${n(v.median)}, range ${n(v.min)} to ${n(v.max)}, ${v.count} samples; one sample is ${v.sample}`,
	].join('\n')
}
