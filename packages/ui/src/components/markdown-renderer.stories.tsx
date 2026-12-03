import type { Meta, StoryObj } from '@storybook/react'
import { MarkdownRenderer } from './markdown-renderer'

const meta = {
  title: 'Components/MarkdownRenderer',
  component: MarkdownRenderer,
  parameters: {
    layout: 'padded',
  },
  tags: ['autodocs'],
} satisfies Meta<typeof MarkdownRenderer>

export default meta
type Story = StoryObj<typeof meta>

const sampleMarkdown = `# Heading 1
This is a paragraph under heading 1.

## Heading 2
This is a paragraph under heading 2.

### Heading 3
This is a paragraph under heading 3.

#### Heading 4
This is a paragraph under heading 4.

##### Heading 5
This is a paragraph under heading 5.

###### Heading 6
This is a paragraph under heading 6.

## Code Examples

Here's some inline code: \`const foo = "bar"\`

### JavaScript Code Block
\`\`\`javascript
function greet(name) {
  console.log(\`Hello, \${name}!\`);
  return true;
}

greet("World");
\`\`\`

### TypeScript Code Block
\`\`\`typescript
interface User {
  id: string;
  name: string;
  email: string;
}

const getUser = async (id: string): Promise<User> => {
  const response = await fetch(\`/api/users/\${id}\`);
  return response.json();
};
\`\`\`

### Python Code Block
\`\`\`python
def fibonacci(n):
    if n <= 1:
        return n
    return fibonacci(n-1) + fibonacci(n-2)

print(fibonacci(10))
\`\`\`

## Lists

### Unordered List
- First item
- Second item
  - Nested item 1
  - Nested item 2
- Third item

### Ordered List
1. First step
2. Second step
   1. Sub-step A
   2. Sub-step B
3. Third step

## Text Formatting

This is **bold text** and this is *italic text*.

This is a [link to Google](https://google.com).

> This is a blockquote. It should be styled differently from regular text.

---

## Table

| Column 1 | Column 2 | Column 3 |
|----------|----------|----------|
| Data 1   | Data 2   | Data 3   |
| Data 4   | Data 5   | Data 6   |
`

export const Default: Story = {
  args: {
    content: sampleMarkdown,
  },
}

export const SimpleText: Story = {
  args: {
    content: 'This is a simple paragraph with **bold** and *italic* text.',
  },
}

export const CodeOnly: Story = {
  args: {
    content: `\`\`\`typescript
const config = {
  theme: 'dark',
  language: 'en',
  features: {
    markdown: true,
    syntax: true,
  }
};
\`\`\``,
  },
}

export const HeadingsOnly: Story = {
  args: {
    content: `# Main Title
## Section Title
### Subsection Title
#### Minor Heading
##### Small Heading
###### Tiny Heading`,
  },
}

export const MermaidDiagram: Story = {
  args: {
    content: `# Architecture Overview

This document describes the request lifecycle through the system.

## Request Flow

\`\`\`mermaid
graph TD
    A[Browser] -->|HTTP Request| B[API Gateway]
    B --> C{Auth Check}
    C -->|Valid| D[Application Server]
    C -->|Invalid| E[401 Unauthorized]
    D --> F[(Database)]
    D --> G[Cache Layer]
    G -->|Cache Hit| D
    F -->|Query Result| D
    D -->|JSON Response| B
    B -->|HTTP Response| A
\`\`\`

## Sequence Diagram

Here's how the authentication flow works:

\`\`\`mermaid
sequenceDiagram
    participant U as User
    participant UI as Frontend
    participant API as Auth API
    participant DB as Database

    U->>UI: Enter credentials
    UI->>API: POST /auth/login
    API->>DB: Validate credentials
    DB-->>API: User record
    API-->>UI: JWT token
    UI-->>U: Redirect to dashboard
\`\`\`

## Summary

The system uses a standard request/response pattern with JWT-based auth.`,
  },
}
