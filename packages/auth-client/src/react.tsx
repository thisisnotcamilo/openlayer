// useAuth keeps the field names the UI destructures from it.

import { type PropsWithChildren, createContext, use, useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { createAuthApi } from './api'
import {
	type BrowserClient,
	type LoginFailure,
	type Me,
	type SessionStore,
	authorizedFetch,
	beginBrowserLogin,
	completeBrowserLogin,
	signOut,
} from './index'

export interface UseAuthResult {
	readonly isLoading: boolean
	readonly user: Me['user'] | null
	readonly role: Me['role'] | null
	readonly administers: boolean
	/** The stored session of a bearer client. Null in cookie mode, where script never sees the session. */
	readonly getAccessToken: () => Promise<string | null>
	/** The transport for every API, Electric and stream request; a 401 signs the provider out. */
	readonly authorizedFetch: typeof fetch
	readonly signIn: (options?: { returnTo?: string }) => Promise<void>
	readonly completeSignIn: (
		callbackUrl: string,
	) => Promise<{ ok: true; returnTo: string | null } | { ok: false; reason: LoginFailure }>
	readonly signOut: () => Promise<void>
}

export interface AuthProviderProps {
	readonly apiUrl: string
	readonly client: BrowserClient
	/** A function is asked for a new redirect on each sign-in: the desktop loopback listener binds a new port each time. */
	readonly redirectUri: string | (() => Promise<string>)
	/** Null in cookie mode (web). Keep one instance for the provider's lifetime. */
	readonly store: SessionStore | null
	readonly postLogoutRedirectUri: string | null
	/** Opens the authorize URL and, for the web, the provider logout URL. */
	readonly openUrl?: (url: string) => void | Promise<void>
}

type AuthState =
	| { readonly kind: 'loading' }
	| { readonly kind: 'signed_out' }
	| { readonly kind: 'signed_in'; readonly me: Me }

const SIGNED_OUT: AuthState = { kind: 'signed_out' }

const AuthContext = createContext<UseAuthResult | null>(null)

const openInThisWindow = (url: string) => window.location.assign(url)

export function AuthProvider({
	apiUrl,
	client,
	redirectUri,
	store,
	postLogoutRedirectUri,
	openUrl = openInThisWindow,
	children,
}: PropsWithChildren<AuthProviderProps>) {
	const [state, setState] = useState<AuthState>({ kind: 'loading' })
	// Each sign-in and sign-out starts a generation. The answer to a request sent
	// in an earlier one (the mount-time 401 that races a sign-in) is stale and must not overwrite the state.
	const generation = useRef(0)
	const settle = useCallback((sentIn: number, next: AuthState) => {
		if (sentIn === generation.current) setState(next)
	}, [])
	const transition = useCallback((next: AuthState) => {
		generation.current += 1
		setState(next)
	}, [])

	const transport = useMemo((): typeof fetch => {
		const send = authorizedFetch(store)
		return async (input, init) => {
			const sentIn = generation.current
			const response = await send(input, init)
			if (response.status === 401) settle(sentIn, SIGNED_OUT)
			return response
		}
	}, [store, settle])
	const api = useMemo(() => createAuthApi(apiUrl, transport), [apiUrl, transport])

	useEffect(() => {
		const sentIn = generation.current
		api.auth.session.me().then(
			(me) => settle(sentIn, { kind: 'signed_in', me }),
			// UNAUTHORIZED and NOT_FOUND (no account) mean signed out; any other failure fails closed too.
			() => settle(sentIn, SIGNED_OUT),
		)
	}, [api, settle])

	const getAccessToken = useCallback(
		async () => (store === null ? null : ((await store.read())?.session ?? null)),
		[store],
	)

	const signIn = useCallback<UseAuthResult['signIn']>(
		async (options) => {
			const redirect = typeof redirectUri === 'string' ? redirectUri : await redirectUri()
			const { authorizeUrl } = await beginBrowserLogin({ apiUrl }, { client, redirectUri: redirect, ...options })
			await openUrl(authorizeUrl)
		},
		[apiUrl, client, redirectUri, openUrl],
	)

	const completeSignIn = useCallback<UseAuthResult['completeSignIn']>(
		async (callbackUrl) => {
			const result = await completeBrowserLogin({ apiUrl }, { callbackUrl, client, store })
			if (!result.ok) return result
			transition({ kind: 'signed_in', me: result.me })
			return { ok: true, returnTo: result.returnTo }
		},
		[apiUrl, client, store, transition],
	)

	const endSession = useCallback<UseAuthResult['signOut']>(async () => {
		const { identityProviderLogoutUrl } = await signOut({ apiUrl }, { store, postLogoutRedirectUri })
		transition(SIGNED_OUT)
		if (client !== 'desktop' && identityProviderLogoutUrl !== null) await openUrl(identityProviderLogoutUrl)
	}, [apiUrl, store, postLogoutRedirectUri, client, openUrl, transition])

	const value = useMemo<UseAuthResult>(() => {
		const me = state.kind === 'signed_in' ? state.me : null
		return {
			isLoading: state.kind === 'loading',
			user: me?.user ?? null,
			role: me?.role ?? null,
			administers: me?.administers ?? false,
			getAccessToken,
			authorizedFetch: transport,
			signIn,
			completeSignIn,
			signOut: endSession,
		}
	}, [state, getAccessToken, transport, signIn, completeSignIn, endSession])

	return <AuthContext value={value}>{children}</AuthContext>
}

export function useAuth(): UseAuthResult {
	const auth = use(AuthContext)
	if (auth === null) throw new Error('useAuth must be called inside AuthProvider')
	return auth
}
