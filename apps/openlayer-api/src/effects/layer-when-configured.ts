import { Config, Effect, Layer, Option } from 'effect'

// A partially configured integration still builds `configured`, so it fails loudly on what is missing.
export const layerWhenConfigured = <A, E1, R1, E2, R2>(
	key: string,
	configured: Layer.Layer<A, E1, R1>,
	disabled: Layer.Layer<A, E2, R2>,
): Layer.Layer<A, E1 | E2 | Config.ConfigError, R1 | R2> =>
	Layer.unwrap(
		Effect.gen(function* () {
			const value = yield* Config.option(Config.String(key))
			const chosen: Layer.Layer<A, E1 | E2, R1 | R2> = Option.isSome(value) ? configured : disabled
			return chosen
		}),
	)
