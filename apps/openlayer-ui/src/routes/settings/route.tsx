import { useHotkeys } from '@humanlayer/react-hotkeys-hook'
import { createFileRoute, Outlet, useLocation, useRouter } from '@tanstack/react-router'

import { AppShell } from '@/components/app/AppShell'
import { HotkeyScopeBoundary } from '@/components/HotkeyScopeBoundary'
import { isSettingsSection, getSettingsSectionTitle } from '@/components/settings/settings-sections'
import { SettingsSectionNav } from '@/components/settings/SettingsSectionNav'
import { HOTKEY_SCOPES } from '@/hooks/hotkeys/scopes'
import { navigateBackFromSettings } from '@/lib/settings-navigation'
import { cn } from '@/lib/utils'

export const Route = createFileRoute('/settings')({
	component: SettingsLayout,
})

function SettingsLayout() {
	const router = useRouter()
	const location = useLocation()
	const creatingProject = location.pathname === '/settings/projects/new'

	useHotkeys(
		'Escape',
		() => {
			navigateBackFromSettings(router.history)
		},
		{
			scopes: [HOTKEY_SCOPES.SETTINGS],
			enabled: !creatingProject,
			enableOnFormTags: true,
			enableOnContentEditable: true,
			preventDefault: true,
		},
		[router],
	)

	const section = location.pathname.split('/').filter(Boolean)[1]
	let title = 'Settings'
	if (creatingProject) title = 'New project'
	else if (isSettingsSection(section)) title = getSettingsSectionTitle(section)

	let maxWidthClass = 'max-w-3xl'
	if (creatingProject) maxWidthClass = 'w-full max-w-6xl'
	else if (section === 'general' || section === 'metrics' || section === 'advanced-metrics')
		maxWidthClass = 'max-w-none'
	else if (section === 'projects' || section === 'users' || section === 'instance') maxWidthClass = 'max-w-5xl'

	return (
		<HotkeyScopeBoundary
			scope={creatingProject ? HOTKEY_SCOPES.PROJECT_CREATE_PAGE : HOTKEY_SCOPES.SETTINGS}
			componentName="SettingsLayout"
		>
			<div className="flex flex-col grow min-h-0">
				<AppShell resizableSidebar={false} sidebar={<SettingsSectionNav />}>
					<div className="h-full overflow-y-auto">
						<div className={cn('px-8 pt-6 pb-12', maxWidthClass)}>
							<h1
								className={cn(
									'font-mono text-lg font-semibold tracking-tight text-foreground',
									creatingProject ? 'mb-2' : 'mb-6',
								)}
							>
								{title}
							</h1>
							<Outlet />
						</div>
					</div>
				</AppShell>
			</div>
		</HotkeyScopeBoundary>
	)
}
