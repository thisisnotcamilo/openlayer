import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@openlayer/ui/components/resizable'
import type { ReactNode, Ref } from 'react'
import type { OnPanelResize, PanelImperativeHandle } from 'react-resizable-panels'
import { useDefaultLayout } from 'react-resizable-panels'

import { AppBreadcrumb } from '@/components/AppBreadcrumb'
import { FOCUSED_AREAS } from '@/hooks/stores/focus-areas'
import { useDiffFullscreenDialogOpen } from '@/hooks/stores/taskDiffReviewStore'

export interface AppShellProps {
	sidebar: ReactNode
	children: ReactNode
	resizableSidebar?: boolean
	layoutKey?: string
	sidebarPanelRef?: Ref<PanelImperativeHandle>
	onSidebarResize?: OnPanelResize
	showBreadcrumb?: boolean
}

export function AppShell({ resizableSidebar = true, ...props }: AppShellProps) {
	if (!resizableSidebar) {
		return <StaticAppShell {...props} />
	}
	return <ResizableAppShell {...props} />
}

function MainPanel({ children, showBreadcrumb = true }: { children: ReactNode; showBreadcrumb?: boolean }) {
	return (
		<div className="flex h-full min-h-0 flex-col overflow-hidden" data-focus-area={FOCUSED_AREAS.MAIN}>
			{showBreadcrumb && <AppBreadcrumb />}
			<div className="min-h-0 flex-1 overflow-hidden">{children}</div>
		</div>
	)
}

function ResizableAppShell({
	sidebar,
	children,
	layoutKey,
	sidebarPanelRef,
	onSidebarResize,
	showBreadcrumb,
}: Omit<AppShellProps, 'resizableSidebar'>) {
	const { defaultLayout: savedPanelLayout, onLayoutChanged } = useDefaultLayout({ id: layoutKey ?? 'app-shell' })
	const diffFullscreenOpen = useDiffFullscreenDialogOpen()

	return (
		<ResizablePanelGroup
			orientation="horizontal"
			disabled={diffFullscreenOpen}
			className="h-auto min-h-0 flex-1 overflow-hidden"
			defaultLayout={savedPanelLayout}
			onLayoutChanged={onLayoutChanged}
		>
			<ResizablePanel
				id="app-shell-sidebar"
				defaultSize="25%"
				minSize="320px"
				collapsible
				collapsedSize={0}
				panelRef={sidebarPanelRef}
				onResize={onSidebarResize}
			>
				<div className="h-full" data-focus-area={FOCUSED_AREAS.LEFT_NAV}>
					{sidebar}
				</div>
			</ResizablePanel>
			<ResizableHandle withHandle />
			<ResizablePanel id="main">
				<MainPanel showBreadcrumb={showBreadcrumb}>{children}</MainPanel>
			</ResizablePanel>
		</ResizablePanelGroup>
	)
}

function StaticAppShell({ sidebar, children, showBreadcrumb }: Omit<AppShellProps, 'resizableSidebar'>) {
	return (
		<div className="flex min-h-0 flex-1 overflow-hidden">
			<div className="h-full shrink-0" data-focus-area={FOCUSED_AREAS.LEFT_NAV}>
				{sidebar}
			</div>
			<div className="min-w-0 flex-1 overflow-hidden">
				<MainPanel showBreadcrumb={showBreadcrumb}>{children}</MainPanel>
			</div>
		</div>
	)
}
