#!/usr/bin/env bun
/**
 * Imports a task export (task.json, artifacts.json, artifact_versions.json,
 * artifact_comments.json, files/) into the running local devstack, so the TUI and the
 * scripted end-to-end test have real data (ADR-19).
 *
 * Usage: bun apps/openlayer-tui/scripts/import-corpus-task.ts <export-dir> <scratch-dir>
 *          [--slug <slug>] [--stack-root <checkout running the devstack>]
 *
 * Rerunning replaces the task's artifacts, versions, and comments. The task and its
 * placeholder session are kept, so their ids stay stable for the end-to-end harness.
 */
import { createHash } from 'node:crypto'
import { cp, mkdir, readFile, rm, stat, symlink } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'

type Row = Record<string, unknown>

/** Reads a text column from an export row, refusing anything that is not a string. */
export function text(row: Row, column: string): string {
	const value = row[column]
	if (typeof value !== 'string') throw new Error(`export column ${column} is ${JSON.stringify(value)}, expected text`)
	return value
}

export interface ExportData {
	task: Row
	artifacts: Row[]
	versions: Row[]
	comments: Row[]
}

export interface ImportTarget {
	taskId: string
	slug: string
	ownerUserId: string
}

export interface ImportRows {
	artifacts: Row[]
	versions: Row[]
	comments: Row[]
	/** S3 objects to upload: export file name to bucket key. */
	uploads: { fileName: string; key: string; contentType: string }[]
}

// A host id no daemon registers, so a delivery to the placeholder session never starts an agent.
export const PLACEHOLDER_HOST_ID = 'tui-import-no-host'

const ARTIFACT_COLUMNS = [
	'id',
	'task_id',
	'task_slug',
	'resource_owner_user_id',
	'file_name',
	'content',
	'content_hash',
	'frontmatter',
	'created_by',
	'created_at',
	'last_updated_at',
	'is_deleted',
	'storage_type',
	's3_key',
	'content_type',
	'file_size_bytes',
]
const VERSION_COLUMNS = [
	'id',
	'artifact_id',
	'task_id',
	'task_slug',
	'resource_owner_user_id',
	'content',
	'content_hash',
	'created_by',
	'created_at',
	'version_number',
]
const COMMENT_COLUMNS = [
	'id',
	'resource_owner_user_id',
	'task_id',
	'created_by_user_id',
	'reply_to_comment_id',
	'created_at',
	'updated_at',
	'content_text',
	'content_json',
	'artifact_id',
	'created_at_artifact_version_id',
	'commented_upon_block_text',
	'previous_block_text',
	'next_block_text',
	'anchor_json',
	'kind',
	'is_resolved',
	'resolved_by_user_id',
	'is_deleted',
	'created_by_agent',
]

/**
 * Remaps ids and owners onto the target task. `fileHash` gives the sha256 hex of an S3
 * file and `textHash` the API's ohash of text, so hashes come out as the API computes them.
 */
export function buildImportRows(
	data: ExportData,
	target: ImportTarget,
	hashes: { textHash: (text: string) => string; fileHash: (fileName: string) => string },
	newId: () => string,
): ImportRows {
	const ids = new Map<string, string>()
	const mapped = (row: Row, column: string): string | null => {
		if (row[column] == null) return null
		const id = text(row, column)
		const fresh = ids.get(id) ?? newId()
		ids.set(id, fresh)
		return fresh
	}
	const owned = { task_id: target.taskId, resource_owner_user_id: target.ownerUserId }
	const uploads: ImportRows['uploads'] = []

	const artifacts = data.artifacts.map((row) => {
		const fileName = text(row, 'file_name')
		const isS3 = row.storage_type === 's3'
		const key = `${target.taskId}/${fileName}`
		if (isS3) uploads.push({ fileName, key, contentType: text(row, 'content_type') })
		return {
			...row,
			...owned,
			id: mapped(row, 'id'),
			task_slug: target.slug,
			created_by: target.ownerUserId,
			s3_key: isS3 ? key : null,
			content_hash: isS3 ? hashes.fileHash(fileName) : hashes.textHash(text(row, 'content')),
		}
	})
	const versions = data.versions.map((row) => ({
		...row,
		...owned,
		id: mapped(row, 'id'),
		artifact_id: mapped(row, 'artifact_id'),
		task_slug: target.slug,
		created_by: target.ownerUserId,
		content_hash: hashes.textHash(text(row, 'content')),
	}))
	const comments = data.comments.map((row) => ({
		...row,
		...owned,
		id: mapped(row, 'id'),
		artifact_id: mapped(row, 'artifact_id'),
		reply_to_comment_id: mapped(row, 'reply_to_comment_id'),
		created_at_artifact_version_id: mapped(row, 'created_at_artifact_version_id'),
		// The export's authors do not exist here; the comments become the owner's.
		created_by_user_id: target.ownerUserId,
		resolved_by_user_id: row.resolved_by_user_id == null ? null : target.ownerUserId,
	}))
	for (const comment of comments) {
		if (!artifacts.some((artifact) => artifact.id === comment.artifact_id)) {
			throw new Error(`comment ${comment.id} points at an artifact outside the export`)
		}
	}
	return { artifacts, versions, comments, uploads }
}

function populateSql(table: string, columns: string[], rows: Row[], tag: string): string {
	const json = JSON.stringify(rows.map((row) => Object.fromEntries(columns.map((c) => [c, row[c] ?? null]))))
	if (json.includes(`$${tag}$`)) throw new Error(`export text contains the quote tag $${tag}$`)
	const list = columns.join(', ')
	return `insert into ${table} (${list}) select ${list} from json_populate_recordset(null::${table}, $${tag}$${json}$${tag}$);\n`
}

export function buildImportSql(rows: ImportRows, target: ImportTarget, workingDirectory: string): string {
	const tag = 'olimport'
	const literal = (value: string) => `'${value.replaceAll("'", "''")}'`
	return [
		'begin;\n',
		// Cascades to artifact_versions, artifact_comments, and the operations log.
		`delete from artifacts where task_id = ${literal(target.taskId)};\n`,
		populateSql('artifacts', ARTIFACT_COLUMNS, rows.artifacts, tag),
		populateSql('artifact_versions', VERSION_COLUMNS, rows.versions, tag),
		populateSql('artifact_comments', COMMENT_COLUMNS, rows.comments, tag),
		`insert into sessions (created_by, resource_owner_user_id, task_id, host_id, working_directory, status, title)
select ${literal(target.ownerUserId)}, ${literal(target.ownerUserId)}, ${literal(target.taskId)}, ${literal(PLACEHOLDER_HOST_ID)}, ${literal(workingDirectory)}, 'ready_for_input', 'TUI import placeholder'
where not exists (select 1 from sessions where task_id = ${literal(target.taskId)} and host_id = ${literal(PLACEHOLDER_HOST_ID)});\n`,
		'commit;\n',
	].join('')
}

export interface DevstackStatus {
	id: string
	routes: { api: string; sync: string; ui: string }
	minio: { bucket: string; accessKeyId: string; secretAccessKey: string; endpoint: string }
}

export async function run(
	command: string[],
	cwd: string,
	options: { stdin?: string; env?: Record<string, string> } = {},
) {
	const process = Bun.spawn(command, {
		cwd,
		stdin: options.stdin === undefined ? 'ignore' : new TextEncoder().encode(options.stdin),
		stdout: 'pipe',
		stderr: 'pipe',
		env: { ...Bun.env, ...options.env },
	})
	const [stdout, stderr, code] = await Promise.all([
		new Response(process.stdout).text(),
		new Response(process.stderr).text(),
		process.exited,
	])
	if (code !== 0) throw new Error(`${command.slice(0, 4).join(' ')} failed (${code}): ${stderr.trim()}`)
	return stdout
}

export const psql = (stackRoot: string, sql: string) =>
	run(
		[
			'docker',
			'compose',
			'exec',
			'-T',
			'postgres',
			'psql',
			'-U',
			'postgres',
			'electric',
			'-v',
			'ON_ERROR_STOP=1',
			'-qAt',
		],
		stackRoot,
		{ stdin: sql },
	)

export async function mainCheckout(): Promise<string> {
	const commonDir = (
		await run(['git', 'rev-parse', '--path-format=absolute', '--git-common-dir'], import.meta.dir)
	).trim()
	return dirname(commonDir)
}

export async function findOrCreateTask(
	stackRoot: string,
	status: DevstackStatus,
	slug: string,
	name: string,
	workflow: { type: string; worktreeTiming: string } = { type: 'prd_tdd', worktreeTiming: 'never' },
): Promise<ImportTarget> {
	const quoted = `'${slug.replaceAll("'", "''")}'`
	const existing = (
		await psql(stackRoot, `select id || '|' || resource_owner_user_id from tasks where slug = ${quoted};`)
	).trim()
	if (existing) {
		const [taskId, ownerUserId] = existing.split('|') as [string, string]
		return { taskId, ownerUserId, slug }
	}
	const caddyDataDir = (await run(['caddy', 'environ'], stackRoot)).match(/^caddy\.AppDataDir=(.*)$/m)?.[1]
	if (!caddyDataDir) throw new Error('caddy environ printed no AppDataDir, so the local CA is unknown')
	const cliEnvironment = {
		OPENLAYER_API_ORIGIN: status.routes.api,
		OPENLAYER_SYNC_ORIGIN: status.routes.sync,
		OPENLAYER_APP_ORIGIN: status.routes.ui,
		OPENLAYER_HOME: join(Bun.env.HOME ?? '', '.openlayer', `openlayer-${status.id}`),
		NODE_EXTRA_CA_CERTS: join(caddyDataDir, 'pki/authorities/local/root.crt'),
	}
	// Created through the API so the task gets its ACL and settings rows like any other.
	const created = JSON.parse(
		await run(
			[
				'bun',
				'--bun',
				'apps/cli/src/index.ts',
				'--local',
				'api',
				'tasks',
				'create',
				'--name',
				name,
				'--slug',
				slug,
				'--workflow-type',
				workflow.type,
				'--worktree-timing',
				workflow.worktreeTiming,
			],
			stackRoot,
			{ env: cliEnvironment },
		),
	) as { task: { id: string; slug: string; resource_owner_user_id: string } }
	if (created.task.slug !== slug) throw new Error(`the API stored slug ${created.task.slug}, expected ${slug}`)
	return { taskId: created.task.id, ownerUserId: created.task.resource_owner_user_id, slug }
}

async function main() {
	const args = Bun.argv.slice(2)
	const option = (flag: string) => {
		const index = args.indexOf(flag)
		if (index === -1) return undefined
		const value = args[index + 1]
		if (!value) throw new Error(`${flag} needs a value`)
		args.splice(index, 2)
		return value
	}
	const slugOption = option('--slug')
	const stackRoot = option('--stack-root') ?? (await mainCheckout())
	const [exportArg, scratchArg] = args
	if (!exportArg || !scratchArg || args.length !== 2) {
		throw new Error('usage: import-corpus-task.ts <export-dir> <scratch-dir> [--slug <slug>] [--stack-root <dir>]')
	}
	const exportDir = resolve(exportArg)
	const scratchDir = resolve(scratchArg)
	const repoRoot = resolve(import.meta.dir, '../../..')
	if (scratchDir.startsWith(`${repoRoot}/`) || scratchDir.startsWith(`${stackRoot}/`)) {
		throw new Error('the scratch directory must be outside the repository')
	}

	const readJson = async (file: string) => JSON.parse(await readFile(join(exportDir, file), 'utf8'))
	const data: ExportData = {
		task: await readJson('task.json'),
		artifacts: await readJson('artifacts.json'),
		versions: await readJson('artifact_versions.json'),
		comments: await readJson('artifact_comments.json'),
	}
	const ticket = typeof data.task.ticket_id === 'string' ? data.task.ticket_id : 'task'
	const slug = slugOption ?? `tui-import-${ticket.toLowerCase()}`

	const status = JSON.parse(
		await run(['bun', '--bun', 'run', 'devstack', 'status', '--json'], stackRoot),
	) as DevstackStatus
	const target = await findOrCreateTask(stackRoot, status, slug, `${ticket} TUI import`)

	// ohash is a dependency of the API, not of this app; resolve it where the API does.
	const { hash } = (await import(Bun.resolveSync('ohash', join(repoRoot, 'apps/openlayer-api')))) as {
		hash: (value: unknown) => string
	}
	const fileBytes = new Map<string, Uint8Array>()
	for (const artifact of data.artifacts) {
		if (artifact.storage_type !== 's3') continue
		const name = text(artifact, 'file_name')
		fileBytes.set(name, new Uint8Array(await readFile(join(exportDir, 'files', name))))
	}
	const fileOf = (name: string) => {
		const bytes = fileBytes.get(name)
		if (!bytes) throw new Error(`files/${name} was not read`)
		return bytes
	}
	const rows = buildImportRows(
		data,
		target,
		{
			textHash: (text) => hash(text),
			fileHash: (name) => createHash('sha256').update(fileOf(name)).digest('hex'),
		},
		() => Bun.randomUUIDv7(),
	)

	// Upload first, so no committed row ever points at a missing object.
	const s3 = new Bun.S3Client({
		endpoint: status.minio.endpoint,
		bucket: status.minio.bucket,
		accessKeyId: status.minio.accessKeyId,
		secretAccessKey: status.minio.secretAccessKey,
	})
	for (const upload of rows.uploads) {
		await s3.write(upload.key, fileOf(upload.fileName), { type: upload.contentType })
	}

	await mkdir(scratchDir, { recursive: true })
	await psql(stackRoot, buildImportSql(rows, target, scratchDir))

	// The symlink points at a copy, so nothing written through it reaches the export.
	const storage = join(scratchDir, '.task-storage', slug)
	const link = join(scratchDir, '.openlayer', 'tasks', slug)
	await rm(storage, { recursive: true, force: true })
	await cp(join(exportDir, 'files'), storage, { recursive: true })
	await mkdir(dirname(link), { recursive: true })
	await rm(link, { force: true })
	await symlink(storage, link)
	await stat(link)

	const counts = (
		await psql(
			stackRoot,
			`select (select count(*) from artifacts where task_id = '${target.taskId}') || ' ' ||
			(select count(*) from artifact_versions where task_id = '${target.taskId}') || ' ' ||
			(select count(*) from artifact_comments where task_id = '${target.taskId}') || ' ' ||
			(select id from sessions where task_id = '${target.taskId}' and host_id = '${PLACEHOLDER_HOST_ID}' limit 1);`,
		)
	).trim()
	const [artifactCount, versionCount, commentCount, sessionId] = counts.split(' ')
	const expected = `${data.artifacts.length} ${data.versions.length} ${data.comments.length}`
	const actual = `${artifactCount} ${versionCount} ${commentCount}`
	console.log(
		JSON.stringify({
			taskId: target.taskId,
			slug,
			sessionId,
			scratchDir,
			uploads: rows.uploads.length,
			rows: actual,
		}),
	)
	if (actual !== expected) throw new Error(`row counts ${actual} do not match the export ${expected}`)
}

if (import.meta.main) {
	main().catch((error: unknown) => {
		console.error(`import-corpus-task: ${error instanceof Error ? error.message : String(error)}`)
		process.exit(1)
	})
}
