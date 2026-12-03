import { Button } from '@openlayer/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@openlayer/ui/components/dialog'
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from '@openlayer/ui/components/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@openlayer/ui/components/tooltip'
import { useQuery } from '@tanstack/react-query'
import { Check, ChevronsUpDown, Plus, Server } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'

import { AddServerForm } from '@/components/servers/AddServerScreen'
import { describeServerProblem, isServerRegistryError, listServers, switchToServer } from '@/integrations/tauri/servers'
import { activeServer } from '@/lib/active-server'

export function ServerSwitcher() {
	const active = activeServer().profile
	const [isAdding, setIsAdding] = useState(false)
	const servers = useQuery({ queryKey: ['desktop-servers'], queryFn: listServers, enabled: active !== null })
	if (!active) return null

	const choose = async (id: string) => {
		if (id === active.id) return
		try {
			await switchToServer(id)
		} catch (error) {
			if (!isServerRegistryError(error)) throw error
			const { title, detail } = describeServerProblem(error)
			toast.error(title, { description: detail })
		}
	}

	return (
		<>
			<DropdownMenu>
				<Tooltip>
					<TooltipTrigger asChild>
						<DropdownMenuTrigger asChild>
							<Button variant="ghost" size="sm" className="h-8 gap-2 px-2" data-testid="server-switcher">
								<Server className="h-4 w-4" />
								<span className="hidden text-xs text-muted-foreground lg:inline">Server</span>
								<span className="max-w-[200px] truncate text-xs">{active.label}</span>
								<ChevronsUpDown className="h-3 w-3 opacity-50" />
							</Button>
						</DropdownMenuTrigger>
					</TooltipTrigger>
					<TooltipContent>Switch server</TooltipContent>
				</Tooltip>
				<DropdownMenuContent align="end" className="w-[260px]">
					<DropdownMenuLabel className="text-xs text-muted-foreground">Servers</DropdownMenuLabel>
					{(servers.data?.servers ?? [active]).map((server) => (
						<DropdownMenuItem
							key={server.id}
							className="cursor-pointer gap-2"
							onClick={() => void choose(server.id)}
						>
							<div className="min-w-0 flex-1">
								<p className="truncate">{server.label}</p>
								<p className="truncate font-mono text-xs text-muted-foreground">{server.baseUrl}</p>
							</div>
							{server.id === active.id && <Check className="h-4 w-4" aria-label="Active server" />}
						</DropdownMenuItem>
					))}
					<DropdownMenuSeparator />
					<DropdownMenuItem className="cursor-pointer gap-2" onClick={() => setIsAdding(true)}>
						<Plus className="h-4 w-4" />
						<span>Add server</span>
					</DropdownMenuItem>
				</DropdownMenuContent>
			</DropdownMenu>
			<Dialog open={isAdding} onOpenChange={setIsAdding}>
				<DialogContent className="sm:max-w-md">
					<DialogHeader>
						<DialogTitle>Add server</DialogTitle>
						<DialogDescription>openlayer switches to the server once it connects.</DialogDescription>
					</DialogHeader>
					<AddServerForm />
				</DialogContent>
			</Dialog>
		</>
	)
}
