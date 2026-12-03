import { Label } from '@openlayer/ui/components/label'

export interface IntegrationNotConfiguredProps {
	readonly name: 'GitHub' | 'Slack'
	readonly app: 'a GitHub App' | 'a Slack app'
	readonly guide: 'deploy/GITHUB.md' | 'deploy/SLACK.md'
}

export function IntegrationNotConfigured({ name, app, guide }: IntegrationNotConfiguredProps) {
	return (
		<div className="space-y-1">
			<Label className="text-sm font-medium">{name}</Label>
			<p className="text-sm text-muted-foreground">
				{name} is not configured on this server. Ask the person who runs openlayer to register {app} for it, as{' '}
				<code className="font-mono text-xs">{guide}</code> describes.
			</p>
		</div>
	)
}
