import { Context, type Effect } from 'effect'

export interface ProviderLoginService {
	readonly run: Effect.Effect<void>
}

export class ProviderLogin extends Context.Service<ProviderLogin, ProviderLoginService>()('ProviderLogin') {}
