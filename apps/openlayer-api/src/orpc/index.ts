import { allowedOriginsFromEnvironment } from '@openlayer/identity/authenticate'
import { ValidationError } from '@orpc/contract'
import { OpenAPIHandler } from '@orpc/openapi/fetch'
import { ORPCError, onError } from '@orpc/server'
import { CORSPlugin, ResponseHeadersPlugin } from '@orpc/server/plugins'
import { StatusCodes } from 'http-status-codes'
import z from 'zod/v4'

import { apiRouter, daemonRouter } from './router'

const corsPlugin = new CORSPlugin({
	origin: [...allowedOriginsFromEnvironment(process.env)],
	credentials: true,
	allowMethods: ['GET', 'HEAD', 'PUT', 'POST', 'DELETE', 'PATCH'],
})

const enrichValidationError = (error: unknown) => {
	if (error instanceof ORPCError && error.code === 'BAD_REQUEST' && error.cause instanceof ValidationError) {
		const zodError = new z.ZodError(error.cause.issues as z.core.$ZodIssue[])
		throw new ORPCError('INPUT_VALIDATION_FAILED', {
			status: StatusCodes.BAD_REQUEST,
			message: z.prettifyError(zodError),
			data: z.flattenError(zodError),
			cause: error.cause,
		})
	}
}

export const apiHandler = new OpenAPIHandler(apiRouter, {
	plugins: [corsPlugin, new ResponseHeadersPlugin()],
	clientInterceptors: [onError(enrichValidationError)],
})

export const daemonApiHandler = new OpenAPIHandler(daemonRouter, {
	plugins: [corsPlugin],
	clientInterceptors: [onError(enrichValidationError)],
})
