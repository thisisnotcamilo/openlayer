import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { InvitationForm } from './InvitationForm'

describe('InvitationForm', () => {
	// Given an email that already has an open invitation, when the admin presses the offered button,
	// then the form asks for a new setup link instead of creating another invitation.
	it('offers a new setup link for an email that already has an open invitation', () => {
		const onReissue = vi.fn()
		const onSubmit = vi.fn()

		render(
			<InvitationForm
				isPending={false}
				errorMessage="This email address already has an open invitation"
				reissueSetupLink={{ email: 'new-hire@example.test', isPending: false, onReissue }}
				onSubmit={onSubmit}
			/>,
		)
		fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'new-hire@example.test' } })
		fireEvent.click(screen.getByRole('button', { name: 'Create a new setup link' }))

		expect(onReissue).toHaveBeenCalledOnce()
		expect(onSubmit).not.toHaveBeenCalled()
	})

	// Given the offer for one address, when the admin edits the address, then the offer is withdrawn,
	// because the button would replace the link of the other invitation.
	it('withdraws the offer once the email field names another address', () => {
		render(
			<InvitationForm
				isPending={false}
				errorMessage="This email address already has an open invitation"
				reissueSetupLink={{ email: 'new-hire@example.test', isPending: false, onReissue: vi.fn() }}
				onSubmit={vi.fn()}
			/>,
		)
		fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'new-hire@example.test' } })
		expect(screen.getByRole('button', { name: 'Create a new setup link' })).toBeTruthy()
		fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'someone-else@example.test' } })

		expect(screen.queryByRole('button', { name: 'Create a new setup link' })).toBeNull()
	})

	// Given no open invitation, the form offers no setup link button.
	it('offers no new setup link without an open invitation', () => {
		render(<InvitationForm isPending={false} errorMessage={null} onSubmit={vi.fn()} />)

		expect(screen.queryByRole('button', { name: /Create a new setup link/ })).toBeNull()
	})
})
