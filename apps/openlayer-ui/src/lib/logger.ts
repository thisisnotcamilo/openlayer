import { ConsoleTransport, Logger, type LogTransport } from '@openlayer/logger/browser'

import { NativeLogTransport } from './native-log-transport'
import { isTauri } from './utils'

const transports: [LogTransport, ...LogTransport[]] = [new ConsoleTransport('debug')]

if (isTauri()) {
	transports.push(new NativeLogTransport('debug'))
}

export const logger = new Logger({
	transports,
	properties: {},
})
