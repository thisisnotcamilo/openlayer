import { registerDroppedFilePathReader } from '@openlayer/ui/lib/dropped-files'
import { QueryClient } from '@tanstack/react-query'
import { createBrowserHistory, createHashHistory, createRouter, RouterProvider } from '@tanstack/react-router'
import { StrictMode } from 'react'
import ReactDOM from 'react-dom/client'

import { DevWarmupNotice } from '@/components/DevWarmupNotice'
import { RouterErrorComponent } from '@/components/RouterErrorComponent'
import { useHorizontalTabsStore } from '@/hooks/stores/horizontalTabsStore'
import { readDroppedPathsAsFiles } from '@/integrations/desktop/filesystem'
import { installFileDropNavigationGuard } from '@/lib/file-drop-navigation-guard'
import { createHorizontalTabHistory } from '@/lib/horizontal-tab-history'
import { migrateArtifactViewMode } from '@/lib/preferences'
import { shouldRetryQuery } from '@/lib/query-retry'
import { isTauri } from '@/lib/utils'

import { Provider as QueryProvider } from './integrations/tanstack-query/root-provider'
import reportWebVitals from './reportWebVitals'
import { routeTree } from './routeTree.gen'

const devstackId = import.meta.env.VITE_PUBLIC_DEVSTACK_ID
if (devstackId) {
	document.title = devstackId
	const favicon = document.querySelector<HTMLLinkElement>('link[rel="icon"]')
	const devstackColor = `#${import.meta.env.VITE_PUBLIC_DEVSTACK_COLOR}`
	if (favicon && /^#[\da-f]{6}$/i.test(devstackColor)) {
		favicon.href = `data:image/svg+xml,${encodeURIComponent(
			`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="${devstackColor}"/><path d="M19 46 29 18h7l10 28h-7l-2-7H27l-2 7Zm10-13h6l-3-9Z" fill="#1b1e28"/></svg>`,
		)}`
	}
}

migrateArtifactViewMode()
installFileDropNavigationGuard()
registerDroppedFilePathReader(readDroppedPathsAsFiles)

const queryClient = new QueryClient({
	defaultOptions: {
		queries: { retry: shouldRetryQuery },
	},
})
const baseHistory = window.location.protocol === 'file:' ? createHashHistory() : createBrowserHistory()
const history = createHorizontalTabHistory(baseHistory, () => {
	if (!isTauri() || window.innerWidth < 768) return null
	return useHorizontalTabsStore.getState().selectedTabId
})
const router = createRouter({
	routeTree,
	history,
	context: {
		queryClient,
		preloadService: null,
	},
	defaultPreload: 'intent',
	scrollRestoration: true,
	defaultStructuralSharing: true,
	defaultPreloadStaleTime: 0,
	defaultErrorComponent: RouterErrorComponent,
})

declare module '@tanstack/react-router' {
	interface Register {
		router: typeof router
	}
}

const rootElement = document.getElementById('app')
if (rootElement && !rootElement.innerHTML) {
	const root = ReactDOM.createRoot(rootElement)
	root.render(
		<StrictMode>
			<QueryProvider queryClient={queryClient}>
				<RouterProvider router={router} />
			</QueryProvider>
			{import.meta.env.DEV && <DevWarmupNotice />}
		</StrictMode>,
	)
}

reportWebVitals()
