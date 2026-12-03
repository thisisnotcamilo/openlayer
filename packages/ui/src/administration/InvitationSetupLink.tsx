import { useCopyToClipboard } from '@uidotdev/usehooks'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@openlayer/ui/components/input-group'
import { Copy } from 'lucide-react'
import { toast } from 'sonner'

export function InvitationSetupLink({ setupLink }: { setupLink: string }) {
	const [, copyToClipboard] = useCopyToClipboard()
	return (
		<div className="space-y-2">
			<p className="text-sm text-muted-foreground">
				Send this link to the invitee so they can set a password and join your organization.
			</p>
			<InputGroup>
				<InputGroupInput readOnly value={setupLink} aria-label="Account setup link" />
				<InputGroupAddon align="inline-end">
					<InputGroupButton
						size="icon-xs"
						aria-label="Copy setup link"
						onClick={() => {
							void copyToClipboard(setupLink)
							toast.success('Copied to clipboard')
						}}
					>
						<Copy />
					</InputGroupButton>
				</InputGroupAddon>
			</InputGroup>
		</div>
	)
}
