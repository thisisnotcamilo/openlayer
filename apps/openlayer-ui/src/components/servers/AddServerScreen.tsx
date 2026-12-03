import { Button } from '@openlayer/ui/components/button'
import { Input } from '@openlayer/ui/components/input'
import { Label } from '@openlayer/ui/components/label'
import { type FormEvent, useState } from 'react'

import {
	addServer,
	describeServerProblem,
	isServerRegistryError,
	type ServerProfile,
	type ServerRegistryError,
	switchToServer,
} from '@/integrations/tauri/servers'
import { hasMacWindowControls } from '@/lib/tauri-chrome'

function hostOf(baseUrl: string): string {
	try {
		return new URL(baseUrl.trim()).host
	} catch {
		return ''
	}
}

function ProblemNotice({ problem }: { problem: ServerRegistryError }) {
	const { title, detail } = describeServerProblem(problem)
	return (
		<div role="alert" className="space-y-1 border border-destructive/40 bg-destructive/10 p-3 text-sm">
			<p className="font-medium text-destructive">{title}</p>
			<p className="break-words text-muted-foreground">{detail}</p>
		</div>
	)
}

export function AddServerForm() {
	const [baseUrl, setBaseUrl] = useState('')
	const [label, setLabel] = useState('')
	const [isAdding, setIsAdding] = useState(false)
	const [problem, setProblem] = useState<ServerRegistryError | null>(null)
	const defaultLabel = hostOf(baseUrl)

	const submit = async (event: FormEvent) => {
		event.preventDefault()
		setIsAdding(true)
		setProblem(null)
		try {
			const { profile } = await addServer(baseUrl.trim(), label.trim() || defaultLabel)
			await switchToServer(profile.id)
		} catch (error) {
			if (!isServerRegistryError(error)) throw error
			setProblem(error)
			setIsAdding(false)
		}
	}

	return (
		<form className="space-y-4" onSubmit={(event) => void submit(event)}>
			<div className="space-y-2">
				<Label htmlFor="server-base-url">Server address</Label>
				<Input
					id="server-base-url"
					type="url"
					required
					autoFocus
					placeholder="https://openlayer.example.com"
					value={baseUrl}
					onChange={(event) => setBaseUrl(event.target.value)}
				/>
			</div>
			<div className="space-y-2">
				<Label htmlFor="server-label">Name</Label>
				<Input
					id="server-label"
					placeholder={defaultLabel || 'Shown in the status bar'}
					value={label}
					onChange={(event) => setLabel(event.target.value)}
				/>
			</div>
			{problem && <ProblemNotice problem={problem} />}
			<Button type="submit" disabled={isAdding || !baseUrl.trim()} className="w-full">
				{isAdding ? 'Connecting…' : 'Add server'}
			</Button>
		</form>
	)
}

function ServerList({ servers, activeId }: { servers: ServerProfile[]; activeId: string | null }) {
	const [switchingId, setSwitchingId] = useState<string | null>(null)
	const [problem, setProblem] = useState<ServerRegistryError | null>(null)

	const connect = async (id: string) => {
		setSwitchingId(id)
		setProblem(null)
		try {
			await switchToServer(id)
		} catch (error) {
			if (!isServerRegistryError(error)) throw error
			setProblem(error)
			setSwitchingId(null)
		}
	}

	return (
		<section aria-label="Your servers" className="space-y-2">
			<h2 className="text-sm font-medium">Your servers</h2>
			<ul className="divide-y border">
				{servers.map((server) => (
					<li key={server.id} className="flex items-center gap-3 px-3 py-2">
						<div className="min-w-0 flex-1">
							<p className="truncate text-sm">{server.label}</p>
							<p className="truncate font-mono text-xs text-muted-foreground">{server.baseUrl}</p>
						</div>
						<Button
							size="sm"
							variant="secondary"
							disabled={switchingId !== null}
							onClick={() => void connect(server.id)}
						>
							{switchingId === server.id
								? 'Connecting…'
								: server.id === activeId
									? 'Try again'
									: 'Connect'}
						</Button>
					</li>
				))}
			</ul>
			{problem && <ProblemNotice problem={problem} />}
		</section>
	)
}

export function AddServerScreen({
	problem,
	servers,
	activeId,
}: {
	problem: ServerRegistryError | null
	servers: ServerProfile[]
	activeId: string | null
}) {
	const listIsBroken = problem?.kind === 'malformed' || problem?.kind === 'storage'
	return (
		<div className="flex h-dvh flex-col bg-background text-foreground">
			{hasMacWindowControls() && <div data-tauri-drag-region className="tauri-titlebar-drag-region" />}
			<main className="flex flex-1 items-center justify-center overflow-auto px-4 py-8">
				<div className="w-full max-w-md space-y-6">
					<div className="space-y-2">
						<h1 className="text-lg font-medium">
							{servers.length > 0 ? 'Choose a server' : 'Connect to an openlayer server'}
						</h1>
						<p className="text-sm text-muted-foreground">Enter the address your team uses for openlayer.</p>
					</div>
					{problem && <ProblemNotice problem={problem} />}
					{!listIsBroken && servers.length > 0 && <ServerList servers={servers} activeId={activeId} />}
					{!listIsBroken && <AddServerForm />}
				</div>
			</main>
		</div>
	)
}
