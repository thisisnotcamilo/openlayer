import { Layer, Logger, ManagedRuntime } from 'effect'

import { type ConnectionMetrics, ConnectionMetricsLive } from './connection-metrics.service'
import { DurableStreamsHttpClientLive } from './durable-streams-http-client.service'
import { type DurableStreamsProxy, DurableStreamsProxyLive } from './durable-streams-proxy.service'
import { ElectricProxyHttpClientLive } from './electric-http-client.service'
import { type ElectricProxy, ElectricProxyLive } from './electric-proxy.service'
import { type HttpPoolMetrics, HttpPoolMetricsLive, HttpPoolMetricsPollerLive } from './http-pool-metrics.service'
import {
	type ProcessResourceMetrics,
	ProcessResourceMetricsLive,
	ProcessResourceMetricsPollerLive,
} from './process-resource-metrics.service'
import {
	makeProxyRuntimeConfig,
	type ProxyRuntimeConfig,
	ProxyRuntimeConfigLive,
	type ProxyRuntimeConfigValues,
} from './proxy-runtime-config.service'
import { UndiciDiagnosticsLive } from './undici-diagnostics.service'
import { ResponseEditorGatewayLive, type YjsGateway } from './yjs-gateway.service'

export type AppRuntimeServices =
	| ConnectionMetrics
	| ElectricProxy
	| DurableStreamsProxy
	| YjsGateway
	| ProxyRuntimeConfig
	| HttpPoolMetrics
	| ProcessResourceMetrics

const MetricsCoreLive = Layer.mergeAll(ConnectionMetricsLive, HttpPoolMetricsLive)
const ProcessResourceMetricsWithConnectionsLive = ProcessResourceMetricsLive.pipe(Layer.provide(ConnectionMetricsLive))
const ProcessResourceMetricsPollerWithMetricsLive = ProcessResourceMetricsPollerLive.pipe(
	Layer.provide(ProcessResourceMetricsWithConnectionsLive),
)

const makeAppObservabilityLive = (proxyRuntimeConfig: ProxyRuntimeConfigValues) =>
	Layer.mergeAll(
		Logger.layer([Logger.withConsoleLog(Logger.formatJson)]),
		MetricsCoreLive,
		ProcessResourceMetricsWithConnectionsLive,
		HttpPoolMetricsPollerLive.pipe(Layer.provide(MetricsCoreLive)),
		ProcessResourceMetricsPollerWithMetricsLive,
		// UndiciDiagnosticsLive needs ProxyRuntimeConfig to map upstream origins → UpstreamName.
		UndiciDiagnosticsLive.pipe(
			Layer.provide(Layer.mergeAll(ConnectionMetricsLive, ProxyRuntimeConfigLive(proxyRuntimeConfig))),
		),
	)

const makeProxyLayer = (proxyRuntimeConfig: ProxyRuntimeConfigValues) => {
	const runtimeConfigLive = ProxyRuntimeConfigLive(proxyRuntimeConfig)
	const electricHttpClientWithConfigLive = ElectricProxyHttpClientLive.pipe(Layer.provide(runtimeConfigLive))
	const durableStreamsHttpClientWithConfigLive = DurableStreamsHttpClientLive.pipe(Layer.provide(runtimeConfigLive))

	return Layer.mergeAll(
		runtimeConfigLive,
		ElectricProxyLive.pipe(Layer.provide(electricHttpClientWithConfigLive)),
		DurableStreamsProxyLive.pipe(Layer.provide(durableStreamsHttpClientWithConfigLive)),
		ResponseEditorGatewayLive.pipe(
			Layer.provide(Layer.mergeAll(runtimeConfigLive, durableStreamsHttpClientWithConfigLive)),
		),
	)
}

export const makeAppLayer = (options: { readonly proxyRuntimeConfig: ProxyRuntimeConfigValues }) =>
	makeProxyLayer(options.proxyRuntimeConfig).pipe(
		Layer.provideMerge(makeAppObservabilityLive(options.proxyRuntimeConfig)),
	)

export const makeProductionAppLayer = (proxyRuntimeConfig: ProxyRuntimeConfigValues) =>
	makeAppLayer({ proxyRuntimeConfig })

type AppRuntimeError = Layer.Error<ReturnType<typeof makeProductionAppLayer>>
export type AppRuntime = ManagedRuntime.ManagedRuntime<AppRuntimeServices, AppRuntimeError>

export function createAppRuntime<E>(
	layer: Layer.Layer<AppRuntimeServices, E, never>,
): ManagedRuntime.ManagedRuntime<AppRuntimeServices, E> {
	return ManagedRuntime.make(layer)
}

/**
 * App runtime for tests that authenticate via `testAuthContext`: the real proxy and observability
 * layers. Callers own the runtime: `await runtime.dispose()` on teardown stops the pollers.
 */
export const createTestAppRuntime = (options: {
	readonly electricShapeUrl: string
	readonly durableStreamsOrigin: string
}): AppRuntime => createAppRuntime(makeAppLayer({ proxyRuntimeConfig: makeProxyRuntimeConfig(options) }))
