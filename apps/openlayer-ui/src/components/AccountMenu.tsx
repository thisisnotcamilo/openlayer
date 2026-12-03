import { useAuth } from '@openlayer/auth-client/react'
import { Button } from '@openlayer/ui/components/button'
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from '@openlayer/ui/components/dropdown-menu'
import { useNavigate } from '@tanstack/react-router'
import { ChevronsUpDown, LogOutIcon, UserRound } from 'lucide-react'
import { useState } from 'react'

export function AccountMenu() {
	const { user, administers: isAdmin } = useAuth()
	const [isOpen, setIsOpen] = useState(false)
	const navigate = useNavigate()

	if (!user) return null

	return (
		<DropdownMenu open={isOpen} onOpenChange={setIsOpen}>
			<DropdownMenuTrigger asChild>
				<Button variant="ghost" size="sm" className="h-8 gap-2 px-2" aria-label="Open account menu">
					<UserRound className="h-4 w-4" />
					<span className="max-w-[300px] truncate text-xs">{user.displayName}</span>
					<ChevronsUpDown className="h-3 w-3 opacity-50" />
				</Button>
			</DropdownMenuTrigger>

			<DropdownMenuContent align="end" className="w-[240px]">
				<DropdownMenuLabel className="truncate text-xs text-muted-foreground">{user.email}</DropdownMenuLabel>
				<DropdownMenuSeparator />
				{isAdmin && (
					<>
						<DropdownMenuLabel className="text-xs text-muted-foreground">Administration</DropdownMenuLabel>
						<DropdownMenuItem
							className="cursor-pointer gap-2"
							onClick={() => {
								setIsOpen(false)
								navigate({ to: '/settings/users', search: {} })
							}}
						>
							<span className="flex-1">Manage users</span>
						</DropdownMenuItem>
						<DropdownMenuSeparator />
					</>
				)}
				<DropdownMenuItem
					asChild
					onClick={() => void navigate({ to: '/auth/signout' })}
					className="group cursor-pointer"
				>
					<div className="flex flex-row">
						<LogOutIcon className="size-4 group-hover:text-background" />
						<span>Sign out</span>
					</div>
				</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	)
}
