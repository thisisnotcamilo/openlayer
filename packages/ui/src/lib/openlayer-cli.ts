const OPENLAYER_CLI_TARGETS = {
	local: {
		packageSpecifier: '@openlayer/cli@dev',
		environmentFlag: '--local',
	},
	prod: {
		packageSpecifier: '@openlayer/cli@latest',
		environmentFlag: null,
	},
} as const

export type OpenlayerCliStage = keyof typeof OPENLAYER_CLI_TARGETS

export function isOpenlayerCliStage(value: unknown): value is OpenlayerCliStage {
	return typeof value === 'string' && Object.hasOwn(OPENLAYER_CLI_TARGETS, value)
}

export function getOpenlayerCliTarget(stage: OpenlayerCliStage) {
	return OPENLAYER_CLI_TARGETS[stage]
}

export function getOpenlayerCliInstallCommand(stage: OpenlayerCliStage): string {
	return `npm install -g ${getOpenlayerCliTarget(stage).packageSpecifier}`
}

export function getOpenlayerCliNpxCommand(stage: OpenlayerCliStage, args: string): string {
	return `npx ${getOpenlayerCliTarget(stage).packageSpecifier} ${args}`
}
