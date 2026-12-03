import { homedir } from 'node:os'
import { join } from 'node:path'

// The desktop app sets OPENLAYER_STATE_DIR to one directory per server, so two servers' daemons never share state.
export function openlayerStateDir(): string {
	return process.env.OPENLAYER_STATE_DIR || join(homedir(), '.openlayer', 'openlayer')
}
