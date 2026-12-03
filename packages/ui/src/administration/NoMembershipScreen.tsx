import { Button } from '@openlayer/ui/components/button'
import { Card, CardHeader } from '@openlayer/ui/components/card'
import { UserPlus } from 'lucide-react'

export function NoMembershipScreen({ email, onSignOut }: { email?: string; onSignOut: () => void }) {
	return (
		<div className="flex h-full min-h-screen grow flex-col items-center justify-center bg-background p-4">
			<Card className="w-full max-w-md gap-4 p-6 text-center">
				<CardHeader className="flex w-full flex-col items-center gap-2 px-0">
					<UserPlus className="mx-auto mb-2 size-12 text-muted-foreground" />
					<h1 className="text-xl font-semibold">Ask an admin for an invitation</h1>
					<p className="text-muted-foreground">
						You signed in, but your account isn&apos;t a member of this server. Ask an admin to invite you,
						then sign in again.
					</p>
				</CardHeader>
				<Button variant="outline" onClick={onSignOut}>
					Sign out
				</Button>
				{email && <p className="text-sm text-muted-foreground">Signed in as {email}</p>}
			</Card>
		</div>
	)
}
