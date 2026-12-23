// The CLI built for this instance; this fork publishes no npm package to install or npx.
const OPENLAYER_CLI_TARGETS = {
	local: {
		executable: 'bun apps/cli/src/index.ts',
		environmentFlag: '--local',
	},
	prod: {
		executable: 'openlayer',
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

export function getOpenlayerCliCommand(stage: OpenlayerCliStage, args: string): string {
	return `${getOpenlayerCliTarget(stage).executable} ${args}`
}
