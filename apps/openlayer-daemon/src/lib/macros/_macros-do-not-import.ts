// Bun macros (https://bun.com/docs/bundler/macros). Import only through ./index.ts so the
// `with { type: 'macro' }` attribute always applies and they run at build time.

function requireEnvironment(key: string): string | undefined {
	return process.env[key]
}

function requireEnvironmentWithDefault(key: string, defaultValue: string): string {
	return process.env[key] ?? defaultValue
}

export function BuildTypeMacro() {
	return requireEnvironment('BUILD_TYPE')
}

export function BuildVersionMacro() {
	return requireEnvironmentWithDefault('BUILD_VERSION', 'dev')
}

export function LogBaseMacro() {
	return requireEnvironment('LOG_BASE')
}
