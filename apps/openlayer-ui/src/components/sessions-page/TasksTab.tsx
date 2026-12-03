import { useNavigate } from '@tanstack/react-router'
import { List, SquareKanban } from 'lucide-react'

import { OnboardingEmptyState } from '@/components/onboarding/OnboardingEmptyState'
import { WiredBoardTasksView } from '@/components/sessions-page/WiredBoardTasksView'
import { WiredListTasksView } from '@/components/sessions-page/WiredListTasksView'
import { useHasAnyOrgTask } from '@/hooks/live-queries/useHasAnyTask'
import { useTaskViewPreferencesStore } from '@/hooks/stores/taskViewPreferencesStore'
import { useCommandPaletteAction } from '@/hooks/useCommandPaletteAction'
import { isTauri } from '@/lib/utils'

export function TasksTab() {
	const navigate = useNavigate()

	const layout = useTaskViewPreferencesStore((s) => s.layout)
	const setLayout = useTaskViewPreferencesStore((s) => s.setLayout)

	// One palette action, always naming the layout you are not in. It writes the
	// preference rather than navigating — the layout is not a route.
	const isList = layout === 'list'
	useCommandPaletteAction({
		id: 'tasks-switch-layout',
		label: isList ? 'Tasks: Board view' : 'Tasks: List view',
		icon: isList ? SquareKanban : List,
		onSelect: () => setLayout(isList ? 'board' : 'list'),
	})

	const { hasTask, isReady } = useHasAnyOrgTask()
	if (isTauri() && isReady && !hasTask) {
		const onCreateFirstTask = (projectId?: string) =>
			navigate({ to: '/tasks/new', search: { workflow: 'freeform', projectId } })
		const onCreateWorkflowTask = (projectId?: string) =>
			navigate({ to: '/tasks/new', search: { workflow: 'outline_only', showWorkflow: true, projectId } })
		return (
			<div className="flex h-full min-h-0 flex-col">
				<OnboardingEmptyState onCreateTask={onCreateFirstTask} onCreateWorkflowTask={onCreateWorkflowTask} />
			</div>
		)
	}

	return layout === 'list' ? <WiredListTasksView /> : <WiredBoardTasksView />
}
