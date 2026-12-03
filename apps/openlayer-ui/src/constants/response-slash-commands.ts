import type { SlashCommand } from '@openlayer/ui/components/rich-text-editor'
import { OPENLAYER_SLASH_COMMANDS } from '@openlayer/ui/constants/openlayer-skills'
import { RPI_SLASH_COMMANDS } from '@openlayer/ui/constants/rpi-skills'
import { COMPACT_COMMAND, SYSTEM_SLASH_COMMANDS } from '@openlayer/ui/constants/system-slash-commands'

export const SIMPLE_RESPONSE_RESTATE_COMMAND = '/bro'
export const SIMPLE_RESPONSE_RESTATE_PROMPT =
	'Restate your last message. Stop using jargon and speak coherently. State it more simply and concisely, like one human talking to another.'
export const COMPACT_RESPONSE_COMMAND = COMPACT_COMMAND

export const RESPONSE_SLASH_COMMANDS: SlashCommand[] = [
	{ name: SIMPLE_RESPONSE_RESTATE_COMMAND, source: 'bundled' },
	...SYSTEM_SLASH_COMMANDS,
	...OPENLAYER_SLASH_COMMANDS,
	...RPI_SLASH_COMMANDS,
]
