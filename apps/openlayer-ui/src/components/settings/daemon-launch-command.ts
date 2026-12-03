import { getOpenlayerCliTarget, isOpenlayerCliStage, type OpenlayerCliStage } from '@openlayer/ui/lib/openlayer-cli'

const REMOTE_DAEMON_BUILD_TYPE_FALLBACK = 'prod'

export function resolveDaemonLaunchBuildType({
	remoteDaemonBuildType,
	uiBuildType,
}: {
	remoteDaemonBuildType?: string
	uiBuildType?: string
}): OpenlayerCliStage {
	if (isOpenlayerCliStage(remoteDaemonBuildType)) return remoteDaemonBuildType
	if (isOpenlayerCliStage(uiBuildType)) return uiBuildType
	return REMOTE_DAEMON_BUILD_TYPE_FALLBACK
}

export function buildDaemonLaunchCommand({
	remoteDaemonBuildType,
	token,
	uiBuildType,
}: {
	remoteDaemonBuildType?: string
	token: string
	uiBuildType?: string
}): string {
	const daemonBuildType = resolveDaemonLaunchBuildType({ remoteDaemonBuildType, uiBuildType })
	// The CLI built for this instance; this fork publishes no npm package to install or npx.
	const executable = daemonBuildType === 'local' ? 'bun apps/cli/src/index.ts' : 'openlayer'
	const commandParts = [executable, 'daemon', 'launch']
	const { environmentFlag } = getOpenlayerCliTarget(daemonBuildType)

	if (environmentFlag) commandParts.push(environmentFlag)

	// printf is a shell builtin, so the token reaches the CLI's stdin without appearing in any process's arguments.
	return `printf '%s\\n' ${token} | OPENLAYER_LAUNCH_TOKEN_STDIN=1 ${commandParts.join(' ')}`
}
