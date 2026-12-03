import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { InvitationSetupLink } from './InvitationSetupLink'

describe('InvitationSetupLink', () => {
	// Given an invitation for someone without an account, when the admin presses copy,
	// then the setup link they must hand over is shown and lands on the clipboard.
	it('shows the setup link and copies it to the clipboard', async () => {
		const writeText = vi.fn().mockResolvedValue(undefined)
		Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
		const setupLink = 'https://auth.example.test/ui/v2/login/user/init?code=abc123'

		render(<InvitationSetupLink setupLink={setupLink} />)

		expect(screen.getByRole('textbox', { name: 'Account setup link' })).toHaveValue(setupLink)
		fireEvent.click(screen.getByRole('button', { name: 'Copy setup link' }))
		await waitFor(() => expect(writeText).toHaveBeenCalledWith(setupLink))
	})
})
