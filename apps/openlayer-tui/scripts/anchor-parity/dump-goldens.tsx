/**
 * Dumps goldens for the Rust document and feedback modules by running the real web code: the
 * V2 viewer (`useMarkdownViewerV2Editor` mounted through `MarkdownViewerV2` in a happy-dom React
 * root), then `collectAnchorBlocks`, the anchor creators and resolvers, `projectArtifactComments`,
 * `exportFeedbackMarkdown` and `executeBulkArtifactDelivery`.
 *
 * Usage:
 *   bun dump-goldens.tsx blocks <out-dir> <file.md>...
 *   bun dump-goldens.tsx anchors <fixture.json> <out.json>
 *   bun dump-goldens.tsx feedback <fixture.json> <out-dir>
 *   bun dump-goldens.tsx corpus-placements <task-export-dir> <out.json>
 *   bun dump-goldens.tsx doc <file.md>
 *
 * Placements are written as block positions, `[blockIndex, utf16Offset]`, the form the Rust
 * `AnchorPlacement` uses, instead of ProseMirror positions.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { requireFromUi } from './dom'

// packages/ui modules load after `./dom` has installed the DOM globals some of them read at import.
const { blockOffsetToPos, collectAnchorBlocks, createRangeAnchor, createWholeBlockAnchor, posToBlockOffset } =
	await import('../../../../packages/ui/src/artifact-viewer-v2/anchor/block-text-offsets')
const { parseAnchorV2, resolveAnchor, resolveApproximateAnchor } =
	await import('../../../../packages/ui/src/artifact-viewer-v2/anchor/resolve')
const { projectArtifactComments } =
	await import('../../../../packages/ui/src/artifact-viewer-v2/comments/project-comments')
const { exportFeedbackMarkdown } = await import('../../../../packages/ui/src/artifact-viewer-v2/export/export-feedback')
const { MarkdownViewerV2 } = await import('../../../../packages/ui/src/artifact-viewer-v2/viewer/MarkdownViewerV2')
const { useMarkdownViewerV2Editor } =
	await import('../../../../packages/ui/src/artifact-viewer-v2/viewer/useMarkdownViewerV2Editor')
const { executeBulkArtifactDelivery } =
	await import('../../../openlayer-ui/src/components/artifact-viewer-v2/delivery/executeBulkArtifactDelivery')

const React = requireFromUi('react') as typeof import('react')
const { createRoot } = requireFromUi('react-dom/client') as typeof import('react-dom/client')
const { act } = React

type ViewerEditor = NonNullable<ReturnType<typeof useMarkdownViewerV2Editor>>
type ViewerDoc = ViewerEditor['state']['doc']
type AnchorBlock = ReturnType<typeof collectAnchorBlocks>[number]
type AnchorV2 = NonNullable<ReturnType<typeof parseAnchorV2>>
type BlockPosition = [number, number]

interface GoldenBlock {
	blockType: string
	blockText: string
}

type GoldenPlacement =
	| { status: 'resolved'; start: BlockPosition; end: BlockPosition }
	| { status: 'outdated'; approximate: { block: number; edge: 'after' | 'before' } | null }

async function renderViewerDoc(content: string): Promise<ViewerDoc> {
	let editor: ViewerEditor | null = null
	function Probe() {
		const created = useMarkdownViewerV2Editor({ content })
		editor = created
		// The real viewer mounts the editor; mounting fires `create`, where FrontmatterNode inserts its
		// block and StarterKit's TrailingNode may append an empty paragraph.
		return React.createElement(MarkdownViewerV2, { editor: created })
	}
	const root = createRoot(document.createElement('div'))
	await act(async () => {
		root.render(React.createElement(Probe))
	})
	const mounted: ViewerEditor | null = editor
	if (!mounted) throw new Error('useMarkdownViewerV2Editor returned no editor')
	if (!mounted.isInitialized) {
		await act(() => new Promise<void>((resolve) => mounted.once('create', () => resolve())))
	}
	const doc = mounted.state.doc
	await act(async () => root.unmount())
	return doc
}

async function dumpBlocks(content: string): Promise<GoldenBlock[]> {
	const doc = await renderViewerDoc(content)
	return collectAnchorBlocks(doc).map((block) => ({ blockType: block.type, blockText: block.text }))
}

/** A position that starts a placement: a block node's own start, or a position in its text. */
function fromPosition(blocks: AnchorBlock[], pos: number): BlockPosition {
	const index = blocks.findIndex((block) => block.pos === pos)
	if (index !== -1) return [index, 0]
	return insidePosition(blocks, pos)
}

/** A position that ends a placement: a block node's own end, or a position in its text. */
function toPosition(blocks: AnchorBlock[], pos: number): BlockPosition {
	const index = blocks.findIndex((block) => block.end === pos)
	const block = blocks[index]
	if (block) return [index, block.text.length]
	return insidePosition(blocks, pos)
}

function insidePosition(blocks: AnchorBlock[], pos: number): BlockPosition {
	const index = blocks.findIndex((block) => pos > block.pos && pos < block.end)
	const block = blocks[index]
	if (!block) throw new Error(`position ${pos} is in no anchor block`)
	return [index, posToBlockOffset(block, pos)]
}

function placementOf(blocks: AnchorBlock[], anchor: AnchorV2): GoldenPlacement {
	const placement = resolveAnchor(blocks, anchor)
	if (placement.status === 'resolved') {
		return {
			status: 'resolved',
			start: fromPosition(blocks, placement.from),
			end: toPosition(blocks, placement.to),
		}
	}
	const hint = resolveApproximateAnchor(blocks, anchor)
	return {
		status: 'outdated',
		approximate: hint ? { block: blocks.findIndex((block) => block.pos === hint.blockPos), edge: hint.edge } : null,
	}
}

type CreateSpec = { block: number } | { start: BlockPosition; end: BlockPosition }

interface AnchorsFixture {
	/** Markdown the anchors are created on, relative to the fixture. */
	before: string
	/** Markdown the created and the listed anchors are resolved on. */
	after: string
	create: CreateSpec[]
	resolve: AnchorV2[]
}

async function dumpAnchors(fixturePath: string) {
	const fixture = JSON.parse(readFileSync(fixturePath, 'utf8')) as AnchorsFixture
	const read = (file: string) => readFileSync(path.resolve(path.dirname(fixturePath), file), 'utf8')
	const beforeDoc = await renderViewerDoc(read(fixture.before))
	const before = collectAnchorBlocks(beforeDoc)
	const created = fixture.create.map((spec) => {
		if ('block' in spec) return createWholeBlockAnchor(before, spec.block)
		const pos = ([index, offset]: BlockPosition) => {
			const block = before[index]
			if (!block) throw new Error(`fixture names no block ${index}`)
			return blockOffsetToPos(block, offset)
		}
		return createRangeAnchor(beforeDoc, pos(spec.start), pos(spec.end))
	})
	const after = collectAnchorBlocks(await renderViewerDoc(read(fixture.after)))
	const anchors = [...created.filter((anchor) => anchor !== null), ...fixture.resolve]
	return {
		created,
		placements: anchors.map((anchor) => placementOf(after, anchor)),
	}
}

interface FeedbackFixture {
	fileName: string
	/** Markdown the threads are placed on, for rail order, relative to the fixture. */
	document: string
	/** Display names of members by user id. */
	identities: Record<string, string>
	rows: Parameters<typeof projectArtifactComments>[0]
}

async function dumpFeedback(fixturePath: string, outDir: string) {
	const fixture = JSON.parse(readFileSync(fixturePath, 'utf8')) as FeedbackFixture
	const doc = await renderViewerDoc(readFileSync(path.resolve(path.dirname(fixturePath), fixture.document), 'utf8'))
	const rows = fixture.rows.map((row) => ({ ...row, created_at: BigInt(row.created_at) }))
	const identities = new Map(Object.entries(fixture.identities).map(([id, displayName]) => [id, { displayName }]))
	const { threads } = projectArtifactComments(rows, doc, identities)
	const feedback = exportFeedbackMarkdown({ artifactId: 'artifact', fileName: fixture.fileName }, threads)
	mkdirSync(outDir, { recursive: true })
	for (const mode of ['send', 'send-and-resolve'] as const) {
		let delivered = ''
		await executeBulkArtifactDelivery({
			capability: { kind: 'send' } as Parameters<typeof executeBulkArtifactDelivery>[0]['capability'],
			mode,
			feedback,
			dispatch: async (_intent, markdown) => {
				delivered = markdown
				return { kind: 'queued', transactionId: '1' }
			},
			confirm: async () => {},
			resolveBatch: async () => {},
		})
		writeFileSync(path.join(outDir, `feedback-${mode}.md`), delivered)
	}
	writeFileSync(
		path.join(outDir, 'feedback-root-ids.json'),
		`${JSON.stringify(feedback.rootCommentIds, null, '\t')}\n`,
	)
}

/** Resolves every V2 comment of a task export on its artifact's current text. */
async function dumpCorpusPlacements(exportDir: string) {
	const artifacts = JSON.parse(readFileSync(path.join(exportDir, 'artifacts.json'), 'utf8')) as {
		id: string
		content: string | null
	}[]
	const comments = JSON.parse(readFileSync(path.join(exportDir, 'artifact_comments.json'), 'utf8')) as {
		id: string
		artifact_id: string
		anchor_json: unknown
	}[]
	const blocksByArtifact = new Map<string, AnchorBlock[]>()
	const placements: Record<string, GoldenPlacement> = {}
	for (const comment of comments) {
		const anchor = parseAnchorV2(comment.anchor_json)
		const content = artifacts.find((artifact) => artifact.id === comment.artifact_id)?.content
		if (!anchor || content == null) continue
		let blocks = blocksByArtifact.get(comment.artifact_id)
		if (!blocks) {
			blocks = collectAnchorBlocks(await renderViewerDoc(content))
			blocksByArtifact.set(comment.artifact_id, blocks)
		}
		placements[comment.id] = placementOf(blocks, anchor)
	}
	return placements
}

const writeJson = (out: string, value: unknown) => writeFileSync(out, `${JSON.stringify(value, null, '\t')}\n`)

async function main() {
	const [mode, ...args] = process.argv.slice(2)
	if (mode === 'blocks') {
		const [outDir, ...files] = args
		if (!outDir || files.length === 0) throw new Error('usage: blocks <out-dir> <file.md>...')
		mkdirSync(outDir, { recursive: true })
		for (const file of files) {
			writeJson(
				path.join(outDir, `${path.basename(file, '.md')}.blocks.json`),
				await dumpBlocks(readFileSync(file, 'utf8')),
			)
		}
		return
	}
	if (mode === 'anchors') {
		const [fixture, out] = args
		if (!fixture || !out) throw new Error('usage: anchors <fixture.json> <out.json>')
		writeJson(out, await dumpAnchors(fixture))
		return
	}
	if (mode === 'feedback') {
		const [fixture, outDir] = args
		if (!fixture || !outDir) throw new Error('usage: feedback <fixture.json> <out-dir>')
		await dumpFeedback(fixture, outDir)
		return
	}
	if (mode === 'corpus-placements') {
		const [exportDir, out] = args
		if (!exportDir || !out) throw new Error('usage: corpus-placements <task-export-dir> <out.json>')
		writeJson(out, await dumpCorpusPlacements(exportDir))
		return
	}
	if (mode === 'doc') {
		const [file] = args
		if (!file) throw new Error('usage: doc <file.md>')
		console.log(JSON.stringify((await renderViewerDoc(readFileSync(file, 'utf8'))).toJSON(), null, 1))
		return
	}
	throw new Error('usage: dump-goldens.tsx blocks|anchors|feedback|corpus-placements|doc ...')
}

await main()
process.exit(0)
