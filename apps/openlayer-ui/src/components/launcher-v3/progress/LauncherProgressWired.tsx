import { LauncherProgress, type LauncherV3Operations } from './LauncherProgress'

export interface LauncherProgressWiredProps {
	operations: LauncherV3Operations
}

export function LauncherProgressWired({ operations }: LauncherProgressWiredProps) {
	return (
		<LauncherProgress
			operations={operations.steps}
			recovery={operations.recovery}
			onRetry={operations.onRetry}
			onSkip={operations.onSkip}
			onReset={operations.onReset}
		/>
	)
}
