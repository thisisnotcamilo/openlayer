export function resolveElectricProxyPort(
	env: Partial<Pick<NodeJS.ProcessEnv, 'OPENLAYER_ELECTRIC_PROXY_PORT' | 'PORT'>>,
): number {
	return Number(env.OPENLAYER_ELECTRIC_PROXY_PORT ?? env.PORT) || 8888
}
