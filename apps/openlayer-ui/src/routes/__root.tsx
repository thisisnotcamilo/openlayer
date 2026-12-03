import { CodeLayerToaster } from '@openlayer/ui/components/CodeLayerToaster'
import { TooltipProvider } from '@openlayer/ui/components/tooltip'
import { useIsMobile } from '@openlayer/ui/hooks/use-mobile'
import type { QueryClient } from '@tanstack/react-query'
import { createRootRouteWithContext, Outlet, useRouterState } from '@tanstack/react-router'

import { CommandPalette } from '@/components/CommandPalette'
import { FakeMacTrafficLights } from '@/components/dev/FakeMacTrafficLights'
import { DynamicDocumentTitle } from '@/components/DynamicDocumentTitle'
import { Footer } from '@/components/Footer'
import {
	HorizontalTabChrome,
	HorizontalTabChromeStrip,
	useHorizontalTabChromeState,
} from '@/components/horizontal-tabs/HorizontalTabChrome'
import { HotkeyHelpModal } from '@/components/HotkeyHelpModal'
import { ProviderProvider } from '@/components/ProviderProvider'
import { useSettingsStore } from '@/hooks/stores/settingsStore'
import { useMountEffect } from '@/hooks/useMountEffect'
import { isStandaloneRoute } from '@/lib/auth-routing'
import { hasMacWindowControls, showsFakeWindowControls } from '@/lib/tauri-chrome'
import type { PreloadService } from '@/services/preload-service'

interface MyRouterContext {
	queryClient: QueryClient
	preloadService: PreloadService | null
}

function AppFrame() {
	return (
		<HorizontalTabChrome>
			<RootAppFrame />
		</HorizontalTabChrome>
	)
}

export const Route = createRootRouteWithContext<MyRouterContext>()({
	component: function RootLayout() {
		const initializeDefaultEditorFromEnv = useSettingsStore((s) => s.initializeDefaultEditorFromEnv)
		const pathname = useRouterState({ select: (state) => state.location.pathname })
		useMountEffect(() => {
			void initializeDefaultEditorFromEnv()
		})

		return (
			<TooltipProvider>
				<CodeLayerToaster />
				{showsFakeWindowControls() && <FakeMacTrafficLights />}
				<ProviderProvider>{isStandaloneRoute(pathname) ? <Outlet /> : <AppFrame />}</ProviderProvider>
			</TooltipProvider>
		)
	},
})

function RootAppFrame() {
	const isMobile = useIsMobile()
	const { ownsHorizontalChrome } = useHorizontalTabChromeState()
	const shellOwnsTitlebar =
		useRouterState({
			select: (state) =>
				state.matches.some((match) => match.routeId === '/_app' || match.routeId === '/settings'),
		}) && !isMobile

	return (
		<>
			<DynamicDocumentTitle />
			<div className="flex h-dvh max-h-dvh min-h-dvh flex-col overflow-hidden bg-background">
				<HorizontalTabChromeStrip />
				{hasMacWindowControls() && !shellOwnsTitlebar && !ownsHorizontalChrome && (
					<div data-tauri-drag-region className="tauri-titlebar-drag-region" />
				)}
				<div className="flex min-h-0 flex-1 overflow-auto">
					<Outlet />
				</div>
				<CommandPalette />
				<HotkeyHelpModal />
				<Footer />
			</div>
		</>
	)
}
