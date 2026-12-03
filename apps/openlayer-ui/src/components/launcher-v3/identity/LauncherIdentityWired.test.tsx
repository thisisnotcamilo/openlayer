import '@testing-library/jest-dom/vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { useForm, type UseFormReturn } from 'react-hook-form'
import { afterEach, describe, expect, test, vi } from 'vitest'

import { createLauncherV3DefaultValues, type LauncherV3FormValues } from '@/modules/launcher-v3/launcher-v3-form'

import { LauncherIdentityWired } from './LauncherIdentityWired'

vi.mock('@uidotdev/usehooks', () => ({ useDebounce: <T,>(value: T) => value }))
vi.mock('@/orpc/client', () => ({
	useOpenlayerApi: () => ({
		queryClient: {
			ai: {
				generateTitle: {
					queryOptions: ({ input }: { input: { text: string } }) => ({
						queryKey: ['generate-title', input.text],
						queryFn: async () => ({ title: `Title for ${input.text}` }),
					}),
				},
			},
		},
	}),
}))

function paragraph(text: string) {
	return { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] }
}

function renderRestoredDraft(values: Partial<LauncherV3FormValues>) {
	let form: UseFormReturn<LauncherV3FormValues> | undefined
	function Harness() {
		form = useForm<LauncherV3FormValues>({ defaultValues: createLauncherV3DefaultValues(values) })
		return <LauncherIdentityWired control={form.control} />
	}
	render(
		<QueryClientProvider client={new QueryClient()}>
			<Harness />
		</QueryClientProvider>,
	)
	return form!
}

afterEach(cleanup)

describe('LauncherIdentityWired with a restored draft', () => {
	test('a generated title follows a new prompt', async () => {
		// Given a draft restored with a title openlayer generated for its prompt
		const form = renderRestoredDraft({ title: 'Title for old prompt', prompt: paragraph('old prompt') })
		expect(screen.getByText('Title for old prompt')).toBeInTheDocument()

		// When the user replaces the prompt
		act(() => form.setValue('prompt', paragraph('new prompt')))

		// Then the title is generated again from the new prompt
		await waitFor(() => expect(screen.getByText('Title for new prompt')).toBeInTheDocument())
		expect(form.getValues('titleEditedByHand')).toBe(false)
	})

	test('a typed title stays when the prompt changes', async () => {
		// Given a draft restored with a title the user typed
		const form = renderRestoredDraft({
			title: 'My own title',
			titleEditedByHand: true,
			prompt: paragraph('old prompt'),
		})

		// When the user replaces the prompt
		act(() => form.setValue('prompt', paragraph('new prompt')))

		// Then the typed title is kept
		await new Promise((resolve) => setTimeout(resolve, 50))
		expect(screen.getByText('My own title')).toBeInTheDocument()
	})

	test('restoring a draft does not regenerate its title for the same prompt', async () => {
		// Given a draft restored with a generated title and an unchanged prompt
		renderRestoredDraft({ title: 'Earlier wording', prompt: paragraph('old prompt') })

		// Then the title is not replaced on load
		await new Promise((resolve) => setTimeout(resolve, 50))
		expect(screen.getByText('Earlier wording')).toBeInTheDocument()
	})
})
