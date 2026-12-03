import { Option, Schema } from 'effect'

const IMAGE_EXTENSIONS = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg', 'bmp'] as const
const ImageExtension = Schema.Literals(IMAGE_EXTENSIONS)
type ImageExtension = (typeof IMAGE_EXTENSIONS)[number]
const IMAGE_EXTENSION_PATTERN = new RegExp(`\\.(${IMAGE_EXTENSIONS.join('|')})(\\?|$)`, 'i')

const CONTENT_TYPES: Record<ImageExtension, string> = {
	jpg: 'image/jpeg',
	jpeg: 'image/jpeg',
	png: 'image/png',
	gif: 'image/gif',
	webp: 'image/webp',
	svg: 'image/svg+xml',
	bmp: 'image/bmp',
}

const LINEAR_UPLOAD_HOST = 'uploads.linear.app'

// Ticket markdown is written by people outside the instance, so fetching any URL in it would let them
// reach internal services. Only Linear and GitHub attachment hosts are fetched.
function parseTrustedImageUrl(rawUrl: string): URL | undefined {
	if (!URL.canParse(rawUrl)) return undefined
	const url = new URL(rawUrl)
	if (url.protocol !== 'https:') return undefined
	const { hostname } = url
	const trusted =
		hostname === LINEAR_UPLOAD_HOST || hostname === 'github.com' || hostname.endsWith('.githubusercontent.com')
	return trusted ? url : undefined
}

export function extractImageUrls(markdown: string): Array<{ url: string; altText: string }> {
	const imageRegex = /!\[([^\]]*)\]\(([^)]+)\)/g
	const images: Array<{ url: string; altText: string }> = []

	for (const match of markdown.matchAll(imageRegex)) {
		const altText = match[1] || 'image'
		const url = match[2]
		if (!url) continue
		const parsed = parseTrustedImageUrl(url)
		if (!parsed) continue

		if (
			parsed.hostname === LINEAR_UPLOAD_HOST ||
			(parsed.hostname === 'github.com' && parsed.pathname.startsWith('/user-attachments/assets/')) ||
			IMAGE_EXTENSION_PATTERN.test(parsed.pathname)
		) {
			images.push({ url, altText })
		}
	}

	return images
}

export function getFileExtension(url: string): string {
	try {
		const urlObj = new URL(url)
		const pathname = urlObj.pathname
		const match = pathname.match(/\.([a-zA-Z0-9]+)$/)
		if (match?.[1]) {
			return match[1].toLowerCase()
		}
	} catch {}
	return 'png'
}

export function extractFilenameFromUrl(url: string): string {
	try {
		const urlObj = new URL(url)
		const pathname = urlObj.pathname
		const segments = pathname.split('/').filter(Boolean)
		const lastSegment = segments[segments.length - 1] || 'image'
		const withoutExt = lastSegment.replace(/\.[a-zA-Z0-9]+$/, '')
		const sanitized = withoutExt
			.replace(/[^a-zA-Z0-9-_]/g, '-')
			.replace(/-+/g, '-')
			.replace(/^-|-$/g, '')
		return sanitized || 'image'
	} catch {
		return 'image'
	}
}

export function getContentType(extension: string): string {
	const parsedExtension = Option.getOrUndefined(Schema.decodeUnknownOption(ImageExtension)(extension.toLowerCase()))
	return parsedExtension ? CONTENT_TYPES[parsedExtension] : 'application/octet-stream'
}

export async function downloadTicketImage(
	url: string,
	authHeader?: string,
	maxBytes = 50 * 1024 * 1024,
): Promise<{ buffer: Buffer; contentType: string; filename: string }> {
	const headers: Record<string, string> = {}

	// Signed Linear upload URLs already carry their own auth.
	const parsed = new URL(url)
	if (parsed.hostname === LINEAR_UPLOAD_HOST && !parsed.search.includes('signature=') && authHeader) {
		headers.Authorization = authHeader
	}

	const response = await fetch(url, { headers })

	if (!response.ok) {
		throw new Error(`Failed to download image: ${response.status} ${response.statusText}`)
	}
	const declaredLength = Number(response.headers.get('content-length') ?? 0)
	if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
		throw new Error(`Image exceeds ${maxBytes} byte limit`)
	}

	if (!response.body) throw new Error('Image response has no body')
	const reader = response.body.getReader()
	const chunks: Uint8Array[] = []
	let byteLength = 0
	while (true) {
		const { done, value } = await reader.read()
		if (done) break
		byteLength += value.byteLength
		if (byteLength > maxBytes) {
			await reader.cancel()
			throw new Error(`Image exceeds ${maxBytes} byte limit`)
		}
		chunks.push(value)
	}
	const buffer = Buffer.concat(
		chunks.map((chunk) => Buffer.from(chunk)),
		byteLength,
	)

	const responseContentType = response.headers.get('content-type')
	const extension = getFileExtension(url)
	const contentType = responseContentType || getContentType(extension)

	const baseFilename = extractFilenameFromUrl(url)
	const filename = `${baseFilename}.${extension}`

	return { buffer, contentType, filename }
}
