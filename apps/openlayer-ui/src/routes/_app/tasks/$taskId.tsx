import { useIsMobile } from '@openlayer/ui/hooks/use-mobile'
import { createFileRoute } from '@tanstack/react-router'
import z from 'zod/v4'

import { DesktopTaskDetailPage } from '@/components/task-detail/DesktopTaskDetailPage'
import { useDeepLinkHandoff } from '@/hooks/useDeepLinkHandoff'
import { optionalBooleanSearchParam } from '@/lib/search-params'
import { WiredMobileTaskDetailPage } from '@/mobile/pages/wired/WiredMobileTaskDetailPage'

const taskDetailSearchSchema = z.object({
	session: z.string().optional(),
	view: z.literal('changes').optional(),
	pr: optionalBooleanSearchParam,
	from: z.enum(['archive-tasks']).optional(),
	artifactId: z.string().optional(),
	commentId: z.string().optional(),
	comment: z.string().optional(),
	headingId: z.string().optional(),
	focus: z.literal('workspace').optional(),
	fullscreen: optionalBooleanSearchParam,
	diffFileId: z.string().optional(),
	diffCommentId: z.string().optional(),
	diffPresentation: z.enum(['sidebar', 'primary', 'fullscreen']).optional(),
	deep: z.boolean().optional(),
})

export const Route = createFileRoute('/_app/tasks/$taskId')({
	validateSearch: taskDetailSearchSchema,
	component: TaskDetailPage,
	loader: ({ params, context, location }) => {
		const searchParams = new URLSearchParams(location.search)
		const isFromArchive = searchParams.get('from') === 'archive-tasks'
		context.preloadService?.preloadTaskDetail(params.taskId, isFromArchive)
	},
})

function TaskDetailPage() {
	const { taskId } = Route.useParams()
	const { deep, from, artifactId, commentId, fullscreen, focus, diffFileId, diffCommentId, diffPresentation } =
		Route.useSearch()
	useDeepLinkHandoff(`nav/tasks/${taskId}`, deep)
	const isMobile = useIsMobile()
	if (isMobile) return <WiredMobileTaskDetailPage taskId={taskId} />
	return (
		<DesktopTaskDetailPage
			key={taskId}
			taskId={taskId}
			from={from}
			searchArtifactId={artifactId ?? null}
			searchCommentId={commentId ?? null}
			searchFullscreen={fullscreen ?? null}
			searchDiff={{
				diffFileId: diffFileId ?? null,
				diffCommentId: diffCommentId ?? null,
				diffPresentation: diffPresentation ?? null,
			}}
			searchFocus={focus}
		/>
	)
}
