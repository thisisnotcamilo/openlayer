import type { AuthProviderProps } from '@openlayer/auth-client/react'

import { getDeepLinkScheme } from '@/domains/deep-links/handler'
import { beginLoopbackRedirect, keychainSessionStore } from '@/integrations/tauri/sign-in'
import { openExternal } from '@/lib/url-opener'
import { isTauri } from '@/lib/utils'

export type AuthClientSettings = Omit<AuthProviderProps, 'apiUrl'>

/**
 * The desktop redirect, chosen at build time. Loopback is the default: it needs no OS URL registration
 * and works the same on every platform (RFC 8252 section 7.3). The custom scheme stays selectable.
 */
function desktopRedirectUri(): AuthClientSettings['redirectUri'] {
	const choice: string = import.meta.env.VITE_PUBLIC_DESKTOP_SIGN_IN_REDIRECT || 'loopback'
	if (choice === 'loopback') return beginLoopbackRedirect
	if (choice === 'custom-scheme') return `${getDeepLinkScheme()}://oauth/callback`
	throw new Error(`VITE_PUBLIC_DESKTOP_SIGN_IN_REDIRECT is "${choice}"; use loopback or custom-scheme`)
}

export function authClientSettings(): AuthClientSettings {
	if (isTauri()) {
		return {
			client: 'desktop',
			redirectUri: desktopRedirectUri(),
			store: keychainSessionStore,
			postLogoutRedirectUri: null,
			openUrl: openExternal,
		}
	}
	const origin = window.location.origin
	return { client: 'web', redirectUri: `${origin}/auth/callback`, store: null, postLogoutRedirectUri: `${origin}/` }
}
