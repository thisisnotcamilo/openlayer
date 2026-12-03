import { Button } from '@openlayer/ui/components/button'
import { Check, Copy } from 'lucide-react'
import yaml from 'js-yaml'
import React, { Suspense, lazy, memo, useMemo, useState } from 'react'
import { themeToShikiInput } from '../lib/shiki-theme-mapping'
import { useOptionalTheme } from './theme-provider'
import { defaultUrlTransform as reactMarkdownDefaultUrlTransform } from 'react-markdown'
import { createCodePlugin } from '@streamdown/code'
import remarkBreaks from 'remark-breaks'
import {
	type Components as StreamdownComponents,
	type CustomRendererProps,
	defaultRehypePlugins,
	defaultRemarkPlugins,
	type PluginConfig,
	Streamdown,
	type StreamdownProps,
} from 'streamdown'

import 'streamdown/styles.css'

import { CommandToken } from '@openlayer/ui/components/command-token'

interface MarkdownRendererProps {
    content: string
    variant?: 'terminal' | 'pretty'
    preserveSingleLineBreaks?: boolean
}

/** Parse frontmatter from markdown content */
function parseFrontmatter(content: string): { data: Record<string, unknown>; body: string } {
    const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/)
    if (!match) return { data: {}, body: content }

    try {
        const parsed = yaml.load(match[1] ?? '')
        const data = typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {}
        return { data, body: match[2] ?? '' }
    } catch {
        return { data: {}, body: content }
    }
}

/** Render a frontmatter value */
const FrontmatterValue = memo(({ value }: { value: unknown }) => {
    if (Array.isArray(value)) {
        return (
            <span className="flex flex-wrap gap-1">
                {value.map((item, i) => (
                    <span key={i} className="text-xs border border-border px-1.5 py-0.5 rounded">
                        {String(item)}
                    </span>
                ))}
            </span>
        )
    }
    if (typeof value === 'object' && value !== null) {
        return <span className="font-mono text-xs text-muted-foreground">{JSON.stringify(value)}</span>
    }
    return <span className="text-foreground">{String(value)}</span>
})

FrontmatterValue.displayName = 'FrontmatterValue'

/** Render frontmatter as floating key/value pairs */
const FrontmatterBlock = memo(({ data }: { data: Record<string, unknown> }) => (
    <div className="mb-8 space-y-2 border-b border-border font-mono" style={{ paddingBottom: '1rem' }}>
        {Object.entries(data).map(([key, value]) => (
            <div key={key} className="flex gap-2 text-sm items-baseline">
                <span className="text-muted-foreground shrink-0">{key}:</span>
                <FrontmatterValue value={value} />
            </div>
        ))}
    </div>
))

FrontmatterBlock.displayName = 'FrontmatterBlock'

/** navigator.clipboard can reject silently in WKWebView; fall back to the legacy
 * textarea + execCommand path so copy works in the native app too. */
async function copyTextToClipboard(text: string): Promise<void> {
    try {
        await navigator.clipboard.writeText(text)
        return
    } catch {
        // fall through to the legacy path
    }
    const textarea = document.createElement('textarea')
    textarea.value = text
    textarea.style.position = 'fixed'
    textarea.style.opacity = '0'
    document.body.appendChild(textarea)
    textarea.select()
    document.execCommand('copy')
    textarea.remove()
}

/** Extract the raw text content of a react-markdown/streamdown node tree. */
export function getMarkdownNodeText(node: unknown): string {
    if (typeof node === 'string') return node
    if (typeof node === 'number') return String(node)
    if (Array.isArray(node)) return node.map(getMarkdownNodeText).join('')
    if (React.isValidElement(node)) return getMarkdownNodeText((node.props as { children?: unknown }).children)
    return ''
}

/** Copy button with local state - avoids re-rendering parent on copy */
export const CodeCopyButton = ({ code }: { code: string }) => {
    const [copied, setCopied] = useState(false)

    const handleCopy = async () => {
        try {
            await copyTextToClipboard(code)
            setCopied(true)
            setTimeout(() => setCopied(false), 2000)
        } catch (error) {
            console.error(error)
        }
    }

    return (
        <Button
            variant="ghost"
            size="icon"
            className="absolute top-2 right-1 h-6 w-6 opacity-0 group-hover:opacity-100 transition-opacity duration-200 z-10 touch:opacity-100 md:touch:opacity-0 md:touch:group-hover:opacity-100 bg-transparent hover:bg-transparent"
            onClick={(e) => {
                e.stopPropagation()
                handleCopy()
            }}
            aria-label="Copy code"
            title="Copy code"
        >
            {copied ? <Check className="h-3 w-3 text-success" /> : <Copy className="h-3 w-3" />}
        </Button>
    )
}

const LazyMermaidDiagram = lazy(() =>
	import('./mermaid-diagram').then((m) => ({ default: m.MermaidDiagram })),
)

/** Mermaid fences in the Streamdown path render through our diagram viewer
 * (expand-to-lightbox, foreignObject fixes) instead of Streamdown's mermaid plugin. */
const StreamdownMermaidBlock = ({ code }: CustomRendererProps) => (
	<Suspense fallback={<div className="animate-pulse bg-muted rounded h-24" />}>
		<LazyMermaidDiagram code={code} />
	</Suspense>
)

const streamdownRenderers = [{ language: 'mermaid', component: StreamdownMermaidBlock }]

/** Streamdown plugins with the shiki highlighter themed to the current app theme —
 * the same mapping the @pierre/diffs viewer uses, so code matches the diff viewer.
 * Streamdown ignores its `shikiTheme` prop whenever a code plugin is present and uses
 * the plugin's own themes, so the theme must be baked into the plugin here. Memoized
 * per theme: the plugins object must stay identity-stable or Streamdown's block
 * memoization re-renders every block on every render. */
function useStreamdownPlugins(): PluginConfig {
	const themeContext = useOptionalTheme()
	const input = themeToShikiInput(themeContext?.theme)
	return useMemo(
		() => ({
			// The app theme system picks one concrete palette; shiki wants a [light, dark]
			// pair, so pass it in both slots. Cast: @streamdown/code binds shiki 3 types
			// while streamdown's bind to the workspace's shiki 2 — interfaces match.
			code: createCodePlugin({
				themes: [input, input] as Parameters<typeof createCodePlugin>[0] extends { themes?: infer T } ? T : never,
			}) as PluginConfig['code'],
			renderers: streamdownRenderers,
		}),
		[input],
	)
}

// Tables render as plain elements styled by the prose classes, matching the previous
// react-markdown renderer; no controls header bar.
const streamdownControls = { table: false, code: false } as const
const singleLineBreakRemarkPlugins = [...Object.values(defaultRemarkPlugins), remarkBreaks]

type SanitizeOptions = {
	protocols?: Record<string, string[]>
	[key: string]: unknown
}

const [streamdownSanitizePlugin, streamdownSanitizeOptions] = defaultRehypePlugins.sanitize as [
	unknown,
	SanitizeOptions,
]
const streamdownRehypePlugins = [
	defaultRehypePlugins.raw,
	[
		streamdownSanitizePlugin,
		{
			...streamdownSanitizeOptions,
			protocols: {
				...streamdownSanitizeOptions.protocols,
				href: [...(streamdownSanitizeOptions.protocols?.href ?? []), 'tauri'],
			},
		},
	],
	defaultRehypePlugins.harden,
] as StreamdownProps['rehypePlugins']

function markdownUrlTransform(url: string): string {
	if (url.startsWith('tauri://localhost/')) return url
	return reactMarkdownDefaultUrlTransform(url)
}

/** Overrides that keep our prose styling authoritative over Streamdown's defaults. */
const sharedStreamdownComponents: StreamdownComponents = {
	p({ children }) {
		return <p>{children}</p>
	},
	li({ children }) {
		// Strip leading whitespace text nodes so numbered lists don't render a newline
		// between the marker and the text.
		if (Array.isArray(children)) {
			const filteredChildren = children.filter((child, index) => {
				if (index === 0 && typeof child === 'string' && child.trim() === '') {
					return false
				}
				return true
			})
			return <li>{filteredChildren}</li>
		}
		return <li>{children}</li>
	},
	inlineCode({ children }) {
		return <CommandToken>{children}</CommandToken>
	},
	// Plain img: streamdown's default wraps images with an always-on download control.
	img(props) {
		return <img {...props} />
	},
	// Replicates streamdown's default pre (the data-block clone drives its block/inline
	// code routing) and layers our own hover copy button over normal code blocks —
	// streamdown's built-in controls are disabled (controls.code false): its copy relies
	// on navigator.clipboard alone, which WKWebView rejects silently.
	pre({ children }) {
		const child = React.isValidElement(children) ? children : null
		const blockChildren = child
			? React.cloneElement(child, { 'data-block': 'true' } as never)
			: children
		const className = String((child?.props as { className?: string } | undefined)?.className ?? '')
		const language = /language-([\w-]+)/.exec(className)?.[1]
		if (language === 'mermaid' || language === 'task-artifact') {
			return <>{blockChildren}</>
		}
		const code = getMarkdownNodeText(
			(child?.props as { children?: unknown } | undefined)?.children ?? children,
		).replace(/\n$/, '')
		return (
			<div className="group relative sd-code-wrap">
				<CodeCopyButton code={code} />
				{blockChildren}
			</div>
		)
	},
	table({ children }) {
		return <table>{children}</table>
	},
	thead({ children }) {
		return <thead>{children}</thead>
	},
	tbody({ children }) {
		return <tbody>{children}</tbody>
	},
	tr({ children }) {
		return <tr>{children}</tr>
	},
	th({ children }) {
		return <th>{children}</th>
	},
	td({ children }) {
		return <td>{children}</td>
	},
	a({ href, children }) {
		return (
			<a
				href={href}
				target="_blank"
				rel="noopener noreferrer"
				className="text-accent underline hover:text-accent/80 transition-colors"
			>
				{children}
			</a>
		)
	},
}

const terminalStreamdownComponents: StreamdownComponents = {
	...sharedStreamdownComponents,
	h1({ children }) {
		return <h1># {children}</h1>
	},
	h2({ children }) {
		return <h2>## {children}</h2>
	},
	h3({ children }) {
		return <h3>### {children}</h3>
	},
	h4({ children }) {
		return <h4>#### {children}</h4>
	},
	h5({ children }) {
		return <h5>##### {children}</h5>
	},
	h6({ children }) {
		return <h6>###### {children}</h6>
	},
}

const prettyStreamdownComponents: StreamdownComponents = {
	...sharedStreamdownComponents,
	h1({ children }) {
		return <h1>{children}</h1>
	},
	h2({ children }) {
		return <h2>{children}</h2>
	},
	h3({ children }) {
		return <h3>{children}</h3>
	},
	h4({ children }) {
		return <h4>{children}</h4>
	},
	h5({ children }) {
		return <h5>{children}</h5>
	},
	h6({ children }) {
		return <h6>{children}</h6>
	},
}

const MarkdownRendererInner = memo(
    ({ content, variant = 'terminal', preserveSingleLineBreaks = false }: MarkdownRendererProps) => {
        const { data: frontmatter, body } = React.useMemo(() => parseFrontmatter(content), [content])
        const streamdownPlugins = useStreamdownPlugins()
        const isPretty = variant === 'pretty'
        const proseClass = isPretty ? 'prose-pretty' : 'prose-terminal'
        const hasFrontmatter = Object.keys(frontmatter).length > 0

        return (
            <div className={`${proseClass} pb-4`}>
                {hasFrontmatter && <FrontmatterBlock data={frontmatter} />}
                <Streamdown
                    components={isPretty ? prettyStreamdownComponents : terminalStreamdownComponents}
                    controls={streamdownControls}
                    lineNumbers={false}
                    parseIncompleteMarkdown={false}
                    plugins={streamdownPlugins}
                    rehypePlugins={streamdownRehypePlugins}
                    remarkPlugins={preserveSingleLineBreaks ? singleLineBreakRemarkPlugins : undefined}
                    urlTransform={markdownUrlTransform}
                >
                    {body}
                </Streamdown>
            </div>
        )
    },
    (prevProps, nextProps) =>
        prevProps.content === nextProps.content &&
        prevProps.variant === nextProps.variant &&
        prevProps.preserveSingleLineBreaks === nextProps.preserveSingleLineBreaks,
)

MarkdownRendererInner.displayName = 'MarkdownRendererInner'

export const MarkdownRenderer = MarkdownRendererInner
