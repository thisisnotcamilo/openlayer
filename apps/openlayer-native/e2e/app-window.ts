import { randomUUID } from 'node:crypto'

import { $, browser, expect } from '@wdio/globals'

export async function waitForAppWindow(): Promise<void> {
	await $('button[aria-label="Open hotkeys guide"]').waitForClickable({
		timeout: 30_000,
		// Each e2e build is ad-hoc signed, so macOS asks again before it reads a saved session, and boot waits on that dialog.
		timeoutMsg:
			'the app UI never became clickable. If the e2e servers.json has a signed-in server, macOS may be showing a Keychain prompt for this build: answer it on screen and rerun',
	})
}

// The embedded driver runs browser.execute as one evaluation that stores the result on window and
// further evaluations that poll for it. A script that starts in the old document and is polled
// from the new one never returns until the 30 second script timeout. Element lookups run in a
// single evaluation, so the reload is awaited with them and browser.execute resumes afterwards.
export async function reloadAppWindow(): Promise<void> {
	const documentToken = randomUUID()
	const oldDocument = $(`html[data-e2e-document="${documentToken}"]`)
	await browser.execute((token) => document.documentElement.setAttribute('data-e2e-document', token), documentToken)
	await expect(oldDocument).toExist()
	await browser.refresh()
	await oldDocument.waitForExist({ reverse: true, timeout: 30_000 })
	await waitForAppWindow()
}
