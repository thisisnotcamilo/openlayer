import type { Meta, StoryObj } from '@storybook/react'
import { ArtifactRaw } from './artifact-raw'

const meta: Meta<typeof ArtifactRaw> = {
  title: 'Components/ArtifactRaw',
  component: ArtifactRaw,
  parameters: {
    layout: 'padded',
  },
}
export default meta

type Story = StoryObj<typeof ArtifactRaw>

export const Default: Story = {
  args: {
    content: '# Hello World\n\nThis is **markdown** content with `code`.',
    fileName: 'README.md',
  },
}

export const CodeFile: Story = {
  args: {
    content: `function greet(name: string): string {
  return \`Hello, \${name}!\`
}

export { greet }`,
    fileName: 'utils.ts',
  },
}

export const LongContent: Story = {
  args: {
    content: Array(100).fill('Lorem ipsum dolor sit amet.').join('\n'),
    fileName: 'long-file.txt',
  },
}

export const NoFileName: Story = {
  args: {
    content: 'Content without a filename header.',
  },
}
