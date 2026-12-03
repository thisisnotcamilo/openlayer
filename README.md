# openlayer

openlayer runs coding agents on your own hosts and keeps every task, plan, and review in one app for your team.

![The openlayer composer with a prompt to add a delete command, set to Claude Code, the RPI workflow, and the notes-cli directory](docs/images/readme-composer.png)

[Docs](docs/README.md) · [Run your first task](docs/tutorials/first-session.md) · [Self-hosting](deploy/README.md) · [Contributing](CONTRIBUTING.md) · [License](LICENSE)

## Install

openlayer runs as one Docker Compose stack on a Linux host. You need Docker with the Compose and buildx plugins, and the host on a [Tailscale](https://tailscale.com) tailnet. Tailscale serves the stack over HTTPS on the host's MagicDNS name, such as `openlayer.<tailnet>.ts.net`. To use your own DNS name and certificate instead, follow [Self-hosting openlayer](deploy/README.md).

```sh
git clone https://github.com/thisisnotcamilo/openlayer.git && cd openlayer
cp deploy/instance.env.example deploy/instance.env   # set OPENLAYER_HOSTNAME to the MagicDNS name
deploy/host/instance.sh origins >deploy/origins.env
printf 'OPENLAYER_RELEASE=%s\n' "$(git rev-parse --short=12 HEAD)" >deploy/release.env
deploy/vm/generate-env.sh deploy/openlayer.env.example deploy/openlayer.env
deploy/vm/openlayer-compose build
for pair in 443:10443 8443:18443 8445:18445 8446:18446 8447:18447; do
	sudo tailscale serve --bg --https="${pair%%:*}" "http://127.0.0.1:${pair#*:}"
done
deploy/vm/openlayer-init
```

`openlayer-init` prints `openlayer-init: done` when every service is up. Open `https://<OPENLAYER_HOSTNAME>`, then create the first admin as [first sign-in](deploy/README.md#first-sign-in) shows. Then [run your first task](docs/tutorials/first-session.md).

## Start a task from one prompt

Describe the change. openlayer creates a task and starts a session on the host you pick.

- Choose the coding agent (Claude Code or Codex), the model, and the effort.
- Pick the host and the directory the agent works in.
- Attach files, or add a Linear issue as context.
- Find every task and session in one list, with its owner and its current step.

![The task list with two demo tasks, their owners, and their session counts](docs/images/readme-task-list.png)

[Choose and run a workflow](docs/guide/skills-workflows.md)

## Plan before the agent writes code

A workflow splits a task into phases, and each phase writes a document you can read and correct.

- Run RPI: research questions, research, design, outline, worktree, implement, and pull request.
- Run PRD / TDD to write requirements and a technical design first, or Freeform to skip planning.
- Review each phase's document before the next phase starts, or let the task advance on its own.
- See where every task stands in its phase graph.

![A task in the RPI workflow after its research and design sessions, with the phase graph beside it](docs/images/readme-rpi-task.png)

[How workflow phases fit together](docs/explanation/workflow-phases.md)

## Run sessions on your own hosts

A daemon on each host runs the agents in checkouts on that host, with that host's agent sign-in.

- Run sessions on your laptop, a workstation, or a server on a private network.
- Connect a host with `openlayer login`, or with a one-time launch token for SSH and CI.
- See which hosts are online, and their Claude usage limits.

![The Hosts settings page with one online host named workstation and a button to generate a launch token](docs/images/readme-hosts.png)

[Run a remote daemon](docs/guide/remote-daemons.md)

## Give every task its own worktree

A workspace config tells openlayer which repositories a task checks out and how to prepare them.

- Create a git worktree per task, on a branch named after the task.
- Check out several repositories side by side for one task.
- Copy untracked files such as `.env` and run a setup command in each worktree.

[Set up a workspace](docs/guide/workspaces.md)

## Connect your tools

- Create tasks from Linear issues and move each issue through your board as phases start.
- Install a GitHub App so the agent reads pull requests and the session shows checks and reviews.
- Mirror the Claude Code sessions you start in a terminal with the [Claude Code plugin](apps/openlayer-claude-code-plugin/README.md).
- Use the desktop app for [macOS](docs/guide/macos-app.md) or [Linux](docs/guide/linux-app.md).

[Connect Linear](docs/guide/linear-integration.md)

## About this fork

openlayer is an unofficial fork of [HumanLayer](https://github.com/humanlayer/humanlayer), taken at commit `f9bd73534a9f`. HumanLayer does not maintain or endorse it.

The fork renames the project and changes it to run on your own infrastructure:

- Sign-in runs through your own Zitadel instead of WorkOS.
- Billing is removed.
- Telemetry and other calls to vendors are switched off.

## License

[Apache License 2.0](LICENSE), as upstream. [NOTICE](NOTICE) credits HumanLayer and lists the vendored directories that keep their MIT licenses.
