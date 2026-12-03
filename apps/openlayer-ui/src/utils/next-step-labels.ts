import { NEXT_STEP_BUTTON_LABELS } from '@openlayer/ui/constants/rpi-skills'

export function getNextStepButtonLabel(nextStepType: string): string {
	return NEXT_STEP_BUTTON_LABELS[nextStepType] ?? 'proceed'
}
