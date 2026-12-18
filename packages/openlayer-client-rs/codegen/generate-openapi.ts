// Writes the OpenAPI 3.0 document progenitor generates the Rust client from.
// Usage: bun generate-openapi.ts <out-file>
import { writeFileSync } from 'node:fs'

import { OpenlayerApiContract } from '@openlayer/openlayer-api-contract/contract-router'
import { OpenAPIGenerator } from '@orpc/openapi'
import { ZodToJsonSchemaConverter } from '@orpc/zod/zod4'

// Every procedure the Rust client calls. Adding a call means adding its operationId here;
// changes to procedures outside this list do not trip the drift check, by design.
const OPERATIONS = new Set([
	'tasks.list',
	'uploads.downloadUrl',
	'comments.create',
	'comments.resolveBatch',
	'comments.delete',
	'auth.session.me',
	'sessions.list',
	'sessions.v2.continue',
	'sessions.interrupt',
	'sessions.fork',
	'sessions.update',
	'sessions.queuedMessages.update',
	'sessions.queuedMessages.delete',
	'sessions.queuedMessages.sendNow',
	'approvals.resolve',
	'tasks.launchDraft',
	'sessions.launch',
	'auth.user.settings.get',
	'durableStreams.sessions.getOrHydrate',
	'agentCommands.discoverWorkspace',
	'tasks.archive',
	'tasks.update',
	'organization.members.list',
	'hosts.alias.list',
	// The TUI's own sign-in (ADR 0013).
	'auth.device.begin',
	'auth.device.poll',
	'auth.session.end',
])

type Json = null | boolean | number | string | Json[] | { [key: string]: Json }
type JsonObject = { [key: string]: Json }

const isObject = (value: Json | undefined): value is JsonObject =>
	value !== null && typeof value === 'object' && !Array.isArray(value)
const isNullSchema = (value: Json) => isObject(value) && value.type === 'null' && Object.keys(value).length === 1

// progenitor parses with the `openapiv3` crate, which only knows OpenAPI 3.0, while oRPC emits 3.1.
// Rewrite the 3.1-only JSON Schema forms oRPC produces into their 3.0 equivalents.
function downconvertSchema(value: Json): Json {
	if (Array.isArray(value)) return value.map(downconvertSchema)
	if (!isObject(value)) return value
	const out: JsonObject = {}
	for (const [key, entry] of Object.entries(value)) out[key] = downconvertSchema(entry)
	if ('const' in out) {
		const constant = out.const
		delete out.const
		out.enum = [constant]
		if (out.type === undefined) {
			out.type =
				typeof constant === 'number'
					? Number.isInteger(constant)
						? 'integer'
						: 'number'
					: typeof constant === 'boolean'
						? 'boolean'
						: 'string'
		}
	}
	if (typeof out.exclusiveMinimum === 'number') {
		out.minimum = out.exclusiveMinimum
		out.exclusiveMinimum = true
	}
	if (typeof out.exclusiveMaximum === 'number') {
		out.maximum = out.exclusiveMaximum
		out.exclusiveMaximum = true
	}
	// A union of literals (z.union([z.literal(7), z.literal(14)])) is an enum; typify cannot flatten it as anyOf.
	for (const union of ['anyOf', 'oneOf'] as const) {
		const variants = out[union]
		if (
			!Array.isArray(variants) ||
			!variants.every(
				(v) =>
					isObject(v) &&
					Array.isArray(v.enum) &&
					v.enum.length === 1 &&
					Object.keys(v).every((k) => k === 'enum' || k === 'type'),
			)
		)
			continue
		const types = new Set(variants.map((v) => (v as JsonObject).type))
		if (types.size !== 1) continue
		delete out[union]
		out.type = [...types][0] ?? null
		out.enum = variants.map((v) => ((v as JsonObject).enum as Json[])[0] ?? null)
	}
	for (const union of ['anyOf', 'oneOf'] as const) {
		const variants = out[union]
		if (!Array.isArray(variants) || !variants.some(isNullSchema)) continue
		const rest = variants.filter((variant) => !isNullSchema(variant))
		delete out[union]
		const [only] = rest
		if (rest.length === 1 && isObject(only)) Object.assign(out, only)
		else out[union] = rest
		out.nullable = true
	}
	return out
}

// Each oRPC error code has its own schema per status, and progenitor then types every error with the
// success type, so a 4xx body fails to deserialize. One shared schema gives a typed oRPC error.
const ORPC_ERROR = {
	type: 'object',
	properties: {
		defined: { type: 'boolean' },
		code: { type: 'string' },
		status: { type: 'integer' },
		message: { type: 'string' },
		data: {},
	},
	required: ['defined', 'code', 'status', 'message'],
}
const ORPC_ERROR_RESPONSE = { 'application/json': { schema: { $ref: '#/components/schemas/OrpcError' } } }

const outFile = process.argv[2]
if (!outFile) throw new Error('usage: bun generate-openapi.ts <out-file>')

const generator = new OpenAPIGenerator({ schemaConverters: [new ZodToJsonSchemaConverter()] })
const spec = await generator.generate(OpenlayerApiContract, { info: { title: 'openlayer-api', version: '0.0.0' } })
// A JSON round trip turns the typed document into plain values the rewrites can walk.
const specPaths: Json = JSON.parse(JSON.stringify(spec.paths ?? {}))
if (!isObject(specPaths)) throw new Error('the OpenAPI document has no paths')

const paths: JsonObject = {}
const found = new Set<string>()
for (const [path, item] of Object.entries(specPaths)) {
	if (!isObject(item)) continue
	const kept: JsonObject = {}
	for (const [method, operation] of Object.entries(item)) {
		if (!isObject(operation) || typeof operation.operationId !== 'string') continue
		if (!OPERATIONS.has(operation.operationId)) continue
		found.add(operation.operationId)
		const responses = operation.responses
		if (isObject(responses)) {
			for (const status of Object.keys(responses)) {
				if (!status.startsWith('2')) responses[status] = { description: status, content: ORPC_ERROR_RESPONSE }
			}
		}
		kept[method] = operation
	}
	if (Object.keys(kept).length > 0) paths[path] = downconvertSchema(kept)
}
const missing = [...OPERATIONS].filter((id) => !found.has(id))
if (missing.length > 0) throw new Error(`operations missing from the contract: ${missing.join(', ')}`)

const spec30 = { ...spec, openapi: '3.0.3', paths, components: { schemas: { OrpcError: ORPC_ERROR } } }
writeFileSync(outFile, `${JSON.stringify(spec30, null, '\t')}\n`)
