import type { SlashCommand } from '@openlayer/ui/components/rich-text-editor'
import { OPENLAYER_SLASH_COMMANDS } from '@openlayer/ui/constants/openlayer-skills'
import { RPI_SLASH_COMMANDS } from '@openlayer/ui/constants/rpi-skills'

// New tasks can invoke bundled skills, but have no session to compact yet.
export const LAUNCHER_FALLBACK_SLASH_COMMANDS: SlashCommand[] = [...OPENLAYER_SLASH_COMMANDS, ...RPI_SLASH_COMMANDS]
