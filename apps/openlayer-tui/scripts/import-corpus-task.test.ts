import { describe, expect, test } from 'bun:test'

import { buildImportRows, buildImportSql, type ExportData } from './import-corpus-task'

const exportData: ExportData = {
	task: { id: 'old-task', ticket_id: 'OD-1' },
	artifacts: [
		{
			id: 'a-md',
			file_name: 'plan.md',
			storage_type: 'postgres',
			content: '# Plan',
			s3_key: null,
			created_by: 'prod-user',
		},
		{
			id: 'a-png',
			file_name: 'shot.png',
			storage_type: 's3',
			content: '',
			content_type: 'image/png',
			s3_key: 'old-task/shot.png',
		},
	],
	versions: [{ id: 'v1', artifact_id: 'a-md', content: '# Draft', version_number: 1 }],
	comments: [
		{
			id: 'c1',
			artifact_id: 'a-md',
			created_at_artifact_version_id: 'v1',
			reply_to_comment_id: null,
			created_by_user_id: 'prod-user',
			resolved_by_user_id: 'prod-user',
		},
		{
			id: 'c2',
			artifact_id: 'a-md',
			created_at_artifact_version_id: null,
			reply_to_comment_id: 'c1',
			created_by_user_id: 'prod-user',
			resolved_by_user_id: null,
		},
	],
}
const target = { taskId: 'new-task', slug: 'tui-import-od-1', ownerUserId: 'dev-user' }

function build() {
	let counter = 0
	return buildImportRows(
		exportData,
		target,
		{ textHash: (text) => `ohash(${text})`, fileHash: (name) => `sha256(${name})` },
		() => `id-${++counter}`,
	)
}

describe('buildImportRows', () => {
	test('Given an export, when remapped, then every reference follows its row to the new id', () => {
		const rows = build()
		const [markdown] = rows.artifacts
		const [version] = rows.versions
		const [root, reply] = rows.comments
		expect(version!.artifact_id).toBe(markdown!.id)
		expect(root!.artifact_id).toBe(markdown!.id)
		expect(root!.created_at_artifact_version_id).toBe(version!.id)
		expect(reply!.reply_to_comment_id).toBe(root!.id)
		expect(reply!.created_at_artifact_version_id).toBeNull()
		expect(new Set([...rows.artifacts, ...rows.versions, ...rows.comments].map((row) => row.id)).size).toBe(5)
	})

	test('Given prod owners, when remapped, then the dev owner authors and resolves and unresolved stays null', () => {
		const rows = build()
		expect(rows.artifacts.every((row) => row.created_by === 'dev-user' && row.task_id === 'new-task')).toBe(true)
		expect(rows.comments[0]!.resolved_by_user_id).toBe('dev-user')
		expect(rows.comments[1]!.resolved_by_user_id).toBeNull()
	})

	test('Given both storage types, when remapped, then hashes and S3 keys follow the API rules', () => {
		const rows = build()
		expect(rows.artifacts[0]).toMatchObject({ content_hash: 'ohash(# Plan)', s3_key: null })
		expect(rows.artifacts[1]).toMatchObject({ content_hash: 'sha256(shot.png)', s3_key: 'new-task/shot.png' })
		expect(rows.versions[0]!.content_hash).toBe('ohash(# Draft)')
		expect(rows.uploads).toEqual([{ fileName: 'shot.png', key: 'new-task/shot.png', contentType: 'image/png' }])
	})

	test('Given a comment on an artifact outside the export, when remapped, then the import refuses', () => {
		const broken = { ...exportData, comments: [{ id: 'c9', artifact_id: 'missing' }] }
		expect(() =>
			buildImportRows(broken, target, { textHash: String, fileHash: String }, () => crypto.randomUUID()),
		).toThrow(/outside the export/)
	})
})

describe('buildImportSql', () => {
	test('Given text that contains the dollar-quote tag, when building SQL, then it refuses instead of breaking out', () => {
		const rows = build()
		rows.artifacts[0]!.content = 'x $olimport$; drop table tasks; --'
		expect(() => buildImportSql(rows, target, '/tmp/scratch')).toThrow(/quote tag/)
	})
})
