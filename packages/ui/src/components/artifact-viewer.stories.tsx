import type { Meta, StoryObj } from '@storybook/react'
import { ArtifactViewer } from './artifact-viewer'
import { designDiscussionMarkdown } from './artifact-viewer/mock-data'
import { ArtifactRaw } from './artifact-raw'

const meta: Meta<typeof ArtifactViewer> = {
  title: 'Shell Demos/ArtifactViewer',
  component: ArtifactViewer,
  parameters: {
    layout: 'fullscreen',
  },
  decorators: [
    (Story) => (
      <div style={{ width: '80%', margin: '2rem auto' }}>
        <Story />
      </div>
    ),
  ],
}
export default meta

type Story = StoryObj<typeof ArtifactViewer>

export const WiderRenderedView: Story = {
  args: {
    content: designDiscussionMarkdown,
    fileName: '03-design-discussion-feature-name.md',
    defaultView: 'rendered',
  },
}

export const WiderRawView: Story = {
  args: {
    content: designDiscussionMarkdown,
    fileName: '03-design-discussion-feature-name.md',
    defaultView: 'raw',
  },
}

export const NonMarkdownFile: Story = {
  args: {
    content: `function hello() {\n  console.log('Hello!')\n}`,
    fileName: 'hello.ts',
  },
}

export const RenderedJson: Story = {
  args: {
    content: JSON.stringify({ task: 'artifact-viewer', enabled: true, limits: { nodes: 50000 } }, null, 2),
    fileName: 'viewer-config.json',
    defaultView: 'rendered',
  },
}

export const InvalidJsonFallback: Story = {
  args: { content: '{ "enabled": yes }\n', fileName: 'broken.json', defaultView: 'rendered' },
}

export const RenderedJsonlMixedRecords: Story = {
  args: {
    content: '{"event":"created","id":1}\ninvalid record\n\n{"event":"finished","id":1}\n',
    fileName: 'events.jsonl',
    defaultView: 'rendered',
  },
}

export const RawJsonlExactSource: Story = {
  args: {
    content: '{ "event": "spaced" }\n\n',
    fileName: 'events.jsonl',
    defaultView: 'raw',
  },
}

export const NoFileName: Story = {
  args: {
    content: '# Some Content\n\nWithout a filename.',
  },
}

const sampleCode = `function greet(name: string): string {
  return \`Hello, \${name}!\`
}

export function processItems(items: string[]): string[] {
  return items.map(greet)
}

// Entry point
export { greet }`

export const RawTabWithSearch: Story = {
  render: () => (
    <div className="w-full">
      <ArtifactRaw
        content={sampleCode}
        fileName="utils.ts"
        searchQuery="function"
        searchCurrentMatch={{ line: 1, occurrence: 0, charIndex: 0 }}
      />
    </div>
  ),
}
