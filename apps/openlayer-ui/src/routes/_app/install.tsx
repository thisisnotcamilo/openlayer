import { Button } from '@openlayer/ui/components/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@openlayer/ui/components/card'
import { createFileRoute, Link } from '@tanstack/react-router'
import { BookOpen, Check, Copy, Server } from 'lucide-react'
import { useState } from 'react'

export const Route = createFileRoute('/_app/install')({
	component: InstallPage,
})

const REPOSITORY_URL = 'https://github.com/thisisnotcamilo/openlayer/blob/main'
const CLI_BUILD_GUIDE_URL = `${REPOSITORY_URL}/deploy/README.md#the-cli`
const DAEMON_GUIDE_URL = `${REPOSITORY_URL}/deploy/DAEMON.md`

const commonQuestions = [
	{
		question: 'What does openlayer keep in its database?',
		answer: 'openlayer stores the work you create with it: your tasks, the agent sessions you run, and the artifacts those sessions produce (research, design discussions, plans, and their versions and comments). It also keeps the settings and integrations you configure, like your organization, projects, and Linear or GitHub connections, so agents have the context they need. Your code stays on your hosts and in your repositories; openlayer coordinates agents against it rather than storing your codebase.',
	},
	{
		question: 'How should I configure openlayer to help me succeed?',
		answer: 'Bring real work, capture context, and review as you go. Connect your issue tracker (Linear or GitHub) so tasks arrive with their context, set up your projects so agents know where to work, and invite the teammates who review your PRs. Then lean on the operating model: start from a real task, let agents research and plan, collaborate on the artifacts, and review before you ship.',
	},
]

function CommandBlock({ command }: { command: string }) {
	const [copied, setCopied] = useState(false)

	const handleCopy = async () => {
		await navigator.clipboard.writeText(command)
		setCopied(true)
		setTimeout(() => setCopied(false), 2000)
	}

	return (
		<div className="relative">
			<pre className="overflow-x-auto rounded-lg bg-muted p-4 pr-14 font-mono text-sm">
				<code>{command}</code>
			</pre>
			<Button
				onClick={handleCopy}
				variant="outline"
				size="icon"
				className="absolute right-2 top-2 h-8 w-8"
				aria-label="Copy command"
			>
				{copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
			</Button>
		</div>
	)
}

function Step({ title, children }: { title: string; children: React.ReactNode }) {
	return (
		<div className="space-y-3">
			<h3 className="font-medium text-foreground">{title}</h3>
			{children}
		</div>
	)
}

function ExternalLink({ href, children }: { href: string; children: React.ReactNode }) {
	return (
		<a href={href} target="_blank" rel="noopener noreferrer" className="font-medium text-primary hover:underline">
			{children}
		</a>
	)
}

function InstallPage() {
	return (
		<div className="flex w-full flex-col items-center p-8">
			<div className="w-full max-w-6xl space-y-6">
				<div className="grid gap-6 lg:grid-cols-2">
					<Card>
						<CardHeader className="p-6">
							<CardTitle>Install openlayer on a host</CardTitle>
							<CardDescription>
								Agents run on your own hosts. Each host runs the openlayer CLI and its daemon, built for
								this server, and shows up here once the daemon is online.
							</CardDescription>
						</CardHeader>
						<CardContent className="space-y-6 pb-6">
							<Step title="1. Get the CLI">
								<p className="text-sm text-muted-foreground">
									The CLI has this server's addresses built in, so a build for another server does not
									work. Ask the person who runs openlayer for the build that matches your host, or
									build it as the{' '}
									<ExternalLink href={CLI_BUILD_GUIDE_URL}>CLI build guide</ExternalLink> describes.
									Put it on your PATH as <code className="font-mono">openlayer</code>.
								</p>
							</Step>

							<Step title="2. Sign in">
								<CommandBlock command="openlayer login" />
								<p className="text-sm text-muted-foreground">
									Open the printed link in a browser, check that the code matches, and approve.
								</p>
							</Step>

							<Step title="3. Start the daemon">
								<p className="text-sm text-muted-foreground">
									Host settings show a launch command for this server. To keep a daemon running on a
									Linux server, follow the{' '}
									<ExternalLink href={DAEMON_GUIDE_URL}>daemon guide</ExternalLink>.
								</p>
								<Button variant="outline" asChild>
									<Link to="/settings/daemons">
										<Server className="mr-2 h-4 w-4" aria-hidden="true" />
										Open host settings
									</Link>
								</Button>
							</Step>
						</CardContent>
					</Card>

					<Card>
						<CardHeader className="p-6">
							<CardTitle>Get oriented</CardTitle>
							<CardDescription>
								openlayer asks you to put in some time to learn a new way of building. A couple of tips
								for your first session.
							</CardDescription>
						</CardHeader>
						<CardContent className="space-y-4 pb-6">
							<div className="rounded-lg bg-accent/10 p-4">
								<h3 className="mb-2 font-medium">A good first task</h3>
								<p className="text-sm text-muted-foreground">
									Choose something real: pick a task you would actually work on. If you already have
									it very well specified, that's great, but openlayer really shines at taking vague
									requests and turning them into high-quality technical specifications for agents to
									implement.
								</p>
							</div>
							<div className="rounded-lg bg-accent/10 p-4">
								<h3 className="mb-2 font-medium">Alignment and collaboration</h3>
								<p className="text-sm text-muted-foreground">
									As you're working, use docs and artifacts to develop a shared mental model with the
									agent. Share a design discussion with a teammate (ideally whoever would be reviewing
									your PR) to get their comments and feedback, and then send those comments to the
									agent.
								</p>
							</div>
							<a
								href={`${REPOSITORY_URL}/README.md`}
								target="_blank"
								rel="noopener noreferrer"
								className="flex flex-col justify-center rounded-lg bg-accent/10 p-4 transition-colors hover:bg-accent/20"
							>
								<h3 className="mb-1 flex items-center gap-2 font-medium text-foreground">
									<BookOpen className="h-4 w-4" aria-hidden="true" />
									Read the docs
								</h3>
								<p className="text-sm text-muted-foreground">
									Setup, self-hosting, and integration guides live in the repository.
								</p>
							</a>
						</CardContent>
					</Card>
				</div>

				<Card>
					<CardHeader className="p-6">
						<CardTitle>Common questions</CardTitle>
						<CardDescription>The things new members most want to know before they dig in.</CardDescription>
					</CardHeader>
					<CardContent className="space-y-4 pb-4">
						{commonQuestions.map((item) => (
							<div key={item.question} className="rounded-lg bg-accent/10 p-4">
								<h3 className="mb-2 font-medium">{item.question}</h3>
								<p className="text-sm text-muted-foreground">{item.answer}</p>
							</div>
						))}
					</CardContent>
				</Card>
			</div>
		</div>
	)
}
