import { Badge } from '@openlayer/ui/components/badge'
import { Button } from '@openlayer/ui/components/button'
import { Label } from '@openlayer/ui/components/label'
import { Separator } from '@openlayer/ui/components/separator'
import { Switch } from '@openlayer/ui/components/switch'
import { useMutation, useQuery } from '@tanstack/react-query'
import { useSearch } from '@tanstack/react-router'
import { AlertCircle, CheckCircle, ExternalLink, Link2 } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'

import type { GitHubCallbackResult } from '@/lib/instance-settings-search'
import { logger } from '@/lib/logger'
import { openIntegrationUrl } from '@/lib/url-opener'
import { isTauri } from '@/lib/utils'
import { type OpenlayerApiClient, useOpenlayerApi } from '@/orpc/client'

import { GitHubConnectionRow } from './GitHubConnectionRow'
import { GitHubIntegrationCard } from './GitHubIntegrationCard'
import { IntegrationNotConfigured } from './IntegrationNotConfigured'
import { SlackIntegrationCard } from './SlackIntegrationCard'

const LINEAR_INTEGRATION_DOCS_URL = 'https://github.com/thisisnotcamilo/openlayer/blob/main/deploy/LINEAR.md'

function IntegrationStatusBadge({ onDisconnect, isPending }: { onDisconnect: () => void; isPending: boolean }) {
	const [hovered, setHovered] = useState(false)

	if (isPending) {
		return (
			<Badge variant="secondary" className="gap-1">
				Disconnecting...
			</Badge>
		)
	}

	return (
		<div onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}>
			{hovered ? (
				<Badge variant="destructive" className="gap-1 cursor-pointer" onClick={onDisconnect}>
					Disconnect?
				</Badge>
			) : (
				<Badge variant="default" className="gap-1">
					<CheckCircle className="h-3 w-3" />
					Connected
				</Badge>
			)}
		</div>
	)
}

type GitHubConnectionsResult = Awaited<ReturnType<OpenlayerApiClient['integrations']['github']['listConnections']>>
type GitHubInstallUrlResult = Awaited<ReturnType<OpenlayerApiClient['integrations']['github']['createInstallUrl']>>
type GitHubRepositoriesResult = Awaited<ReturnType<OpenlayerApiClient['integrations']['github']['listRepositories']>>
type GitHubRefreshResult = Awaited<ReturnType<OpenlayerApiClient['integrations']['github']['refreshConnection']>>
type GitHubDisconnectResult = Awaited<ReturnType<OpenlayerApiClient['integrations']['github']['disconnect']>>
type GitHubConnectionData = GitHubConnectionsResult['connections'][number]

interface WiredGitHubConnectionRowProps {
	readonly connection: GitHubConnectionData
	readonly listRepositories: (connectionId: string) => Promise<GitHubRepositoriesResult>
	readonly refreshConnection: (connectionId: string) => Promise<GitHubRefreshResult>
	readonly disconnectConnection: (connectionId: string) => Promise<GitHubDisconnectResult>
	readonly createRepairUrl: (connectionId: string) => Promise<GitHubInstallUrlResult>
	readonly onConnectionsChanged: () => void
}

// Wired leaf for one installation. Owns that connection's lazy repository query and its refresh,
// disconnect, and reconnect mutations. Each row is independent: its query and mutations key on the
// connection UUID, and its open repository details survive a sibling row's mutation because the row
// keeps its own state across the connection-list refetch (rows are keyed by connection id).
function WiredGitHubConnectionRow({
	connection,
	listRepositories,
	refreshConnection,
	disconnectConnection,
	createRepairUrl,
	onConnectionsChanged,
}: WiredGitHubConnectionRowProps) {
	const [detailsRequested, setDetailsRequested] = useState(false)

	const repositoriesQuery = useQuery({
		queryKey: ['settings', 'integrations', 'github', 'repositories', connection.id],
		queryFn: () => listRepositories(connection.id),
		enabled: detailsRequested,
	})

	const refreshMutation = useMutation({
		mutationFn: () => refreshConnection(connection.id),
		onSuccess: () => {
			toast.success('GitHub connection refreshed')
			onConnectionsChanged()
			if (detailsRequested) void repositoriesQuery.refetch()
		},
		onError: (error: unknown) => {
			logger.error(error, { action: 'refresh_github_connection' })
			toast.error('Could not refresh GitHub connection', {
				description: error instanceof Error ? error.message : undefined,
			})
		},
	})

	const disconnectMutation = useMutation({
		mutationFn: () => disconnectConnection(connection.id),
		onSuccess: ({ success }) => {
			if (success) {
				toast.success('GitHub installation disconnected')
				onConnectionsChanged()
				return
			}
			toast.error('Could not disconnect GitHub', {
				description: 'Local access is preserved. Disconnect again in a moment.',
			})
		},
		onError: (error: unknown) => {
			logger.error(error, { action: 'disconnect_github_connection' })
			toast.error('Could not disconnect GitHub', {
				description: 'Local access is preserved. Disconnect again in a moment.',
			})
		},
	})

	const repairMutation = useMutation({
		mutationFn: () => createRepairUrl(connection.id),
		onSuccess: ({ url }) => {
			openIntegrationUrl(url)
		},
		onError: (error: unknown) => {
			logger.error(error, { action: 'repair_github_connection' })
			toast.error('Could not start GitHub reconnect', {
				description: error instanceof Error ? error.message : undefined,
			})
		},
	})

	const disconnectFailed = disconnectMutation.isError || disconnectMutation.data?.success === false

	return (
		<GitHubConnectionRow
			connection={connection}
			repositories={repositoriesQuery.data?.repositories}
			repositoriesLoading={repositoriesQuery.isLoading}
			repositoriesError={repositoriesQuery.isError}
			refreshPending={refreshMutation.isPending}
			disconnectPending={disconnectMutation.isPending}
			disconnectError={disconnectFailed}
			repairPending={repairMutation.isPending}
			onOpenRepositories={() => setDetailsRequested(true)}
			onRefresh={() => refreshMutation.mutate()}
			onDisconnect={() => disconnectMutation.mutate()}
			onRepair={() => repairMutation.mutate()}
		/>
	)
}

interface WiredGitHubIntegrationCardProps {
	readonly callbackResult?: GitHubCallbackResult
	readonly listConnections: () => Promise<GitHubConnectionsResult>
	readonly createInstallUrl: (connectionId?: string) => Promise<GitHubInstallUrlResult>
	readonly listRepositories: (connectionId: string) => Promise<GitHubRepositoriesResult>
	readonly refreshConnection: (connectionId: string) => Promise<GitHubRefreshResult>
	readonly disconnectConnection: (connectionId: string) => Promise<GitHubDisconnectResult>
	readonly onEnabledChange: (enabled: boolean, onSuccess: () => void) => void
	readonly pollIntervalMs?: number
}

function WiredGitHubIntegrationCard({
	callbackResult,
	listConnections,
	createInstallUrl,
	listRepositories,
	refreshConnection,
	disconnectConnection,
	onEnabledChange,
	pollIntervalMs = 10_000,
}: WiredGitHubIntegrationCardProps) {
	const githubConnectionsQuery = useQuery({
		// callbackResult participates in the key so a completed handoff (?github=connected) refetches
		// immediately without a useEffect; the interval keeps polling for out-of-band GitHub changes.
		queryKey: ['settings', 'integrations', 'github', 'connections', callbackResult ?? 'none'],
		queryFn: listConnections,
		refetchInterval: pollIntervalMs,
	})
	const createGitHubInstallUrlMutation = useMutation({
		mutationFn: () => createInstallUrl(),
		onError: (error: unknown) => {
			logger.error(error, { action: 'create_github_install_url' })
			toast.error('Could not create GitHub install link', {
				description: error instanceof Error ? error.message : undefined,
			})
		},
	})

	const continueGitHubInstall = async () => {
		const { url } = await createGitHubInstallUrlMutation.mutateAsync()
		openIntegrationUrl(url)
	}

	const copyGitHubInstallLink = async () => {
		const { url } = await createGitHubInstallUrlMutation.mutateAsync()
		await navigator.clipboard.writeText(url)
		toast.success('GitHub install link copied')
	}

	const connections = githubConnectionsQuery.data?.connections ?? []
	const refetchConnections = () => void githubConnectionsQuery.refetch()

	return (
		<GitHubIntegrationCard
			connected={connections.length > 0}
			enabled={githubConnectionsQuery.data?.enabled ?? false}
			loading={githubConnectionsQuery.isLoading}
			installLinkPending={createGitHubInstallUrlMutation.isPending}
			callbackResult={callbackResult}
			onContinueInstall={() => void continueGitHubInstall()}
			onCopyInstallLink={() => void copyGitHubInstallLink()}
			onEnabledChange={(checked) => onEnabledChange(checked, refetchConnections)}
		>
			{connections.map((connection) => (
				<WiredGitHubConnectionRow
					key={connection.id}
					connection={connection}
					listRepositories={listRepositories}
					refreshConnection={refreshConnection}
					disconnectConnection={disconnectConnection}
					createRepairUrl={createInstallUrl}
					onConnectionsChanged={refetchConnections}
				/>
			))}
		</GitHubIntegrationCard>
	)
}

export function IntegrationsSection() {
	const { client, queryClient: apiQueryClient } = useOpenlayerApi()
	const { github: githubCallback, github_error: githubError } = useSearch({ from: '/settings/instance' })

	const orgSettingsQuery = useQuery(
		apiQueryClient.auth.admin.organizations.settings.get.queryOptions({
			input: {},
			refetchInterval: 10_000,
		}),
	)

	const linearStatusQuery = useQuery(
		apiQueryClient.integrations.linear.getStatus.queryOptions({
			input: {},
			refetchInterval: 10_000,
		}),
	)

	const disconnectLinearMutation = useMutation(
		apiQueryClient.integrations.linear.disconnect.mutationOptions({
			onSuccess: () => {
				toast.success('Linear disconnected')
				void linearStatusQuery.refetch()
				void orgSettingsQuery.refetch()
			},
			onError: (error) => {
				logger.error(error instanceof Error ? error : new Error('Failed to disconnect Linear'), {
					action: 'disconnect_linear',
				})
				toast.error('Could not disconnect Linear', { description: error.message })
			},
		}),
	)

	const updateOrgSettingsMutation = useMutation(
		apiQueryClient.auth.admin.organizations.settings.set.mutationOptions({
			onSuccess: () => {
				toast.success('Feature settings updated')
				void orgSettingsQuery.refetch()
			},
			onError: (error) => {
				logger.error(error instanceof Error ? error : new Error('Failed to update feature settings'), {
					action: 'update_org_settings',
				})
				toast.error('Could not update feature settings', { description: error.message })
			},
		}),
	)

	const githubCallbackResult: GitHubCallbackResult | undefined = githubError ?? githubCallback
	const githubStatusQuery = useQuery(apiQueryClient.integrations.github.getStatus.queryOptions({ input: {} }))

	return (
		<section>
			<div className="mb-4">
				<h2 className="text-base font-semibold">Integrations</h2>
				<p className="text-sm text-muted-foreground">Connect the tools your organization already uses.</p>
			</div>
			<div className="space-y-6">
				{githubStatusQuery.data?.status === 'not_configured' ? (
					<IntegrationNotConfigured name="GitHub" app="a GitHub App" guide="deploy/GITHUB.md" />
				) : (
					<WiredGitHubIntegrationCard
						callbackResult={githubCallbackResult}
						listConnections={() => client.integrations.github.listConnections({})}
						createInstallUrl={(connectionId) =>
							client.integrations.github.createInstallUrl(connectionId ? { connectionId } : {})
						}
						listRepositories={(connectionId) =>
							client.integrations.github.listRepositories({ connectionId })
						}
						refreshConnection={(connectionId) =>
							client.integrations.github.refreshConnection({ connectionId })
						}
						disconnectConnection={(connectionId) => client.integrations.github.disconnect({ connectionId })}
						onEnabledChange={(checked, onSuccess) =>
							updateOrgSettingsMutation.mutate({ githubIntegrationEnabled: checked }, { onSuccess })
						}
					/>
				)}

				<Separator />

				{/* Linear Integration */}
				<div className="space-y-3">
					<div className="flex items-center justify-between gap-3">
						<div className="flex items-center gap-2">
							<Label className="text-sm font-medium">Linear</Label>
							{linearStatusQuery.data?.connected && !linearStatusQuery.data.needsReauth && (
								<IntegrationStatusBadge
									onDisconnect={() => disconnectLinearMutation.mutate({})}
									isPending={disconnectLinearMutation.isPending}
								/>
							)}
							{linearStatusQuery.data?.needsReauth && (
								<Badge variant="destructive" className="gap-1">
									<AlertCircle className="h-3 w-3" />
									Needs reconnection
								</Badge>
							)}
						</div>
						<Button variant="link" className="h-auto p-0 text-sm" asChild>
							<a href={LINEAR_INTEGRATION_DOCS_URL} target="_blank" rel="noreferrer">
								Setup guide
								<ExternalLink className="ml-1 h-3.5 w-3.5" />
							</a>
						</Button>
					</div>
					<p className="text-sm text-muted-foreground">
						Connect your Linear workspace to sync issue status and link artifacts.
					</p>
					{linearStatusQuery.data?.connected ? (
						<div className="space-y-3">
							<div className="flex items-center justify-between gap-4">
								<div className="space-y-1">
									<Label htmlFor="linear-integration-enabled" className="text-sm">
										Linear integration
									</Label>
									<p className="text-sm text-muted-foreground">
										Allow users to create tasks from Linear issues.
									</p>
								</div>
								<Switch
									id="linear-integration-enabled"
									checked={orgSettingsQuery.data?.linearIntegrationEnabled ?? false}
									onCheckedChange={(checked) =>
										updateOrgSettingsMutation.mutate({ linearIntegrationEnabled: checked })
									}
									disabled={orgSettingsQuery.isLoading || updateOrgSettingsMutation.isPending}
								/>
							</div>
							{linearStatusQuery.data.needsReauth && (
								<Button
									size="sm"
									variant="destructive"
									onClick={async () => {
										const { url } = await client.integrations.linear.createInstallUrl({
											client: isTauri() ? 'native' : 'ui',
										})
										openIntegrationUrl(url)
									}}
								>
									Reconnect Linear
								</Button>
							)}
						</div>
					) : (
						<Button
							variant="outline"
							onClick={async () => {
								const { url } = await client.integrations.linear.createInstallUrl({
									client: isTauri() ? 'native' : 'ui',
								})
								openIntegrationUrl(url)
							}}
						>
							<Link2 className="mr-2 h-4 w-4" />
							Connect Linear
						</Button>
					)}
				</div>

				<Separator />

				<SlackIntegrationCard />
			</div>
		</section>
	)
}
