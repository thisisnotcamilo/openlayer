import { Button } from '@openlayer/ui/components/button'
import { Switch } from '@openlayer/ui/components/switch'
import { SyncGridAnimation } from '@openlayer/ui/components/sync-grid-animation'
import { useQuery } from '@tanstack/react-query'
import { useCopyToClipboard } from '@uidotdev/usehooks'
import { Option, Schema } from 'effect'
import { Copy } from 'lucide-react'
import type { ReactNode } from 'react'
import { toast } from 'sonner'

import { useDiagnosticStore } from '@/hooks/stores/diagnosticStore'
import { useAppVersion } from '@/hooks/useAppVersion'
import { useNetworkStatus } from '@/hooks/useNetworkStatus'
import { checkClaudeInstalled } from '@/integrations/desktop/diagnostics'
import { activeServer } from '@/lib/active-server'
import { buildConfig } from '@/lib/config'
import { isTauri } from '@/lib/utils'
import { useOpenlayerApi } from '@/orpc/client'

const CLAUDE_INSTALL_CMD = 'curl -fsSL https://claude.ai/install.sh | bash'
const BREW_REMEDIATION_CMD = `brew uninstall claude-code 2>/dev/null; ${CLAUDE_INSTALL_CMD}`
const NPM_REMEDIATION_CMD = `npm uninstall -g @anthropic-ai/claude-code 2>/dev/null; ${CLAUDE_INSTALL_CMD}`
const BUN_REMEDIATION_CMD = `bun remove -g @anthropic-ai/claude-code 2>/dev/null; ${CLAUDE_INSTALL_CMD}`

const REMEDIATION_INSTALLATION_SOURCES = ['homebrew', 'npm', 'bun'] as const
const RemediationInstallationSource = Schema.Literals(REMEDIATION_INSTALLATION_SOURCES)

const REMEDIATION_CMDS: Record<(typeof REMEDIATION_INSTALLATION_SOURCES)[number], string> = {
	homebrew: BREW_REMEDIATION_CMD,
	npm: NPM_REMEDIATION_CMD,
	bun: BUN_REMEDIATION_CMD,
}

const ENV_VARS = {
	VITE_PUBLIC_BUILD_VERSION: import.meta.env.VITE_PUBLIC_BUILD_VERSION,
	VITE_PUBLIC_OPENLAYER_API_ORIGIN: activeServer().apiOrigin,

	VITE_PUBLIC_SYNC_ORIGIN: activeServer().syncOrigin,
	DEV: import.meta.env.DEV,
	MODE: import.meta.env.MODE,
	PROD: import.meta.env.PROD,
	BASE_URL: import.meta.env.BASE_URL,
}

export function DiagnosticsSettingsSection() {
	const { queryClient: api } = useOpenlayerApi()

	const {
		data: userInfoData,
		isLoading: userInfoIsLoading,
		error: userInfoError,
	} = useQuery(api.auth.user.info.queryOptions())

	const networkStatus = useNetworkStatus()
	const appVersion = useAppVersion()
	const [, copyToClipboard] = useCopyToClipboard()
	const artifactSidePanelTraceEnabled = useDiagnosticStore((state) => state.artifactSidePanelTraceEnabled)
	const setArtifactSidePanelTraceEnabled = useDiagnosticStore((state) => state.setArtifactSidePanelTraceEnabled)
	let userInfoContent: ReactNode = <p className="text-muted-foreground">No data</p>
	if (userInfoIsLoading) userInfoContent = <p className="text-muted-foreground">Loading…</p>
	else if (userInfoError) userInfoContent = <p className="text-destructive">Error: {userInfoError.message}</p>
	else if (userInfoData) {
		userInfoContent = (
			<div className="flex justify-between">
				<span className="text-muted-foreground">userId:</span>
				<span className="text-foreground">{userInfoData.userId}</span>
			</div>
		)
	}

	const isNative = isTauri()
	const {
		data: diagnosticsData,
		error: diagnosticsErrorRaw,
		isError: diagnosticsIsError,
		isFetching: diagnosticsIsFetching,
		refetch: refetchDiagnostics,
	} = useQuery({
		queryKey: ['claude-diagnostics'],
		queryFn: checkClaudeInstalled,
		enabled: false,
		retry: false,
		networkMode: 'always',
	})
	const diagnosticsResult = diagnosticsIsError ? null : (diagnosticsData ?? null)
	const diagnosticsError = diagnosticsErrorRaw
		? diagnosticsErrorRaw instanceof Error
			? diagnosticsErrorRaw.message
			: String(diagnosticsErrorRaw)
		: null
	const remediationInstallationSource = Option.getOrUndefined(
		Schema.decodeUnknownOption(RemediationInstallationSource)(diagnosticsResult?.installation_source),
	)
	const remediationCmd =
		remediationInstallationSource === undefined ? undefined : REMEDIATION_CMDS[remediationInstallationSource]

	const handleRunDiagnostics = () => {
		void refetchDiagnostics()
	}

	return (
		<div className="space-y-6">
			<section>
				<h3 className="text-sm font-semibold mb-2 text-muted-foreground">Current version</h3>
				<div className="bg-muted/50 rounded-md p-3 font-mono text-xs space-y-1">
					{appVersion && (
						<div className="flex justify-between">
							<span className="text-muted-foreground">native:</span>
							<span className="text-foreground">{appVersion}</span>
						</div>
					)}
					<div className="flex justify-between">
						<span className="text-muted-foreground">build:</span>
						<span className="text-foreground">{buildConfig.version}</span>
					</div>
					<div className="flex justify-between">
						<span className="text-muted-foreground">build type:</span>
						<span className="text-foreground">{buildConfig.type}</span>
					</div>
				</div>
			</section>
			<section>
				<h3 className="text-sm font-semibold mb-2 text-muted-foreground">Artifact viewer</h3>
				<div className="bg-muted/50 rounded-md p-3">
					<div className="flex items-center justify-between gap-4">
						<p className="text-sm font-medium">Artifact side-panel tracing</p>
						<Switch
							checked={artifactSidePanelTraceEnabled}
							onCheckedChange={setArtifactSidePanelTraceEnabled}
							aria-label="Artifact side-panel tracing"
						/>
					</div>
				</div>
			</section>
			<section>
				<h3 className="text-sm font-semibold mb-2 text-muted-foreground">Claude Code</h3>
				<div className="bg-muted/50 rounded-md p-3 space-y-3">
					{!isNative ? (
						<p className="font-mono text-xs text-muted-foreground">
							Claude Code diagnostics require the native app.
						</p>
					) : (
						<>
							<div className="flex items-center gap-2">
								<Button
									variant="outline"
									size="sm"
									onClick={handleRunDiagnostics}
									disabled={diagnosticsIsFetching}
								>
									{diagnosticsIsFetching ? (
										<SyncGridAnimation variant="snake" size="sm" speed={120} className="mr-2" />
									) : null}
									Run diagnostics
								</Button>
							</div>

							{diagnosticsResult && (
								<div className="font-mono text-xs space-y-1">
									<div className="flex justify-between">
										<span className="text-muted-foreground">path:</span>
										<span className="text-foreground truncate ml-4" title={diagnosticsResult.path}>
											{diagnosticsResult.path}
										</span>
									</div>
									<div className="flex justify-between">
										<span className="text-muted-foreground">installed version:</span>
										<span className="text-foreground">
											{diagnosticsResult.version.split(' ')[0]}
										</span>
									</div>
									<div className="flex justify-between">
										<span className="text-muted-foreground">install method:</span>
										<span className="text-foreground">{diagnosticsResult.installation_source}</span>
									</div>
								</div>
							)}

							{diagnosticsResult &&
								!diagnosticsResult.is_recommended &&
								(remediationCmd ? (
									<div className="rounded-md border border-yellow-500/50 bg-yellow-500/10 p-2 text-xs">
										<p className="font-medium text-yellow-600 dark:text-yellow-400">
											Using the native installer is recommended by Anthropic
										</p>
										<p className="text-muted-foreground mt-1">
											Run the following to (1) uninstall the{' '}
											{diagnosticsResult.installation_source} version and (2) reinstall via the
											native installer:
										</p>
										<div className="relative group mt-1 rounded bg-muted px-2 py-1 font-mono break-all">
											{remediationCmd}
											<Button
												variant="ghost"
												size="icon"
												className="absolute top-1 right-1 h-6 w-6 opacity-0 group-hover:opacity-100 transition-opacity"
												onClick={() => {
													void copyToClipboard(remediationCmd)
													toast.success('Copied to clipboard')
												}}
												aria-label="Copy command to clipboard"
											>
												<Copy className="h-3 w-3" />
											</Button>
										</div>
									</div>
								) : (
									<div className="rounded-md border border-yellow-500/50 bg-yellow-500/10 p-2 text-xs">
										<p className="font-medium text-yellow-600 dark:text-yellow-400">
											Non-recommended installation detected
										</p>
										<p className="text-muted-foreground mt-1">
											Claude Code was installed via {diagnosticsResult.installation_source} (
											{diagnosticsResult.path}). For automatic updates and best compatibility,
											reinstall using the native installer from
											https://code.claude.com/docs/en/overview
										</p>
									</div>
								))}

							{diagnosticsError && (
								<p className="font-mono text-xs text-destructive">{diagnosticsError}</p>
							)}
						</>
					)}
				</div>
			</section>

			<section>
				<h3 className="text-sm font-semibold mb-2 text-muted-foreground">User info</h3>
				<div className="bg-muted/50 rounded-md p-3 font-mono text-xs space-y-1">{userInfoContent}</div>
			</section>

			<section>
				<h3 className="text-sm font-semibold mb-2 text-muted-foreground">Environment variables</h3>
				<div className="bg-muted/50 rounded-md p-3 font-mono text-xs space-y-1">
					{Object.entries(ENV_VARS).map(([key, value]) => (
						<div key={key} className="flex justify-between gap-4">
							<span className="text-muted-foreground shrink-0">{key}:</span>
							<span className="text-foreground truncate" title={String(value ?? 'undefined')}>
								{value === undefined ? (
									<span className="text-muted-foreground/50">undefined</span>
								) : value === '' ? (
									<span className="text-muted-foreground/50">(empty)</span>
								) : (
									String(value)
								)}
							</span>
						</div>
					))}
				</div>
			</section>

			<section>
				<h3 className="text-sm font-semibold mb-2 text-muted-foreground">Network</h3>
				<div className="bg-muted/50 rounded-md p-3 font-mono text-xs space-y-1">
					<div className="flex justify-between">
						<span className="text-muted-foreground">status:</span>
						<span className={networkStatus === 'online' ? 'text-green-500' : 'text-destructive'}>
							{networkStatus}
						</span>
					</div>
				</div>
			</section>
		</div>
	)
}
