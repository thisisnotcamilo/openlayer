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
	const { executable, environmentFlag } = getOpenlayerCliTarget(daemonBuildType)
	const commandParts = [executable, 'daemon', 'launch']

	if (environmentFlag) commandParts.push(environmentFlag)

	// printf is a shell builtin, so the token reaches the CLI's stdin without appearing in any process's arguments.
	return `printf '%s\\n' ${token} | OPENLAYER_LAUNCH_TOKEN_STDIN=1 ${commandParts.join(' ')}`
}
