import { mkdir } from 'node:fs/promises'
import path from 'node:path'

import { $, browser, expect } from '@wdio/globals'

import { reloadAppWindow, waitForAppWindow } from './app-window.js'

const artifactsDir = path.join(import.meta.dirname, 'artifacts')

describe('app window', () => {
	it('renders the UI, takes clicks, and runs scripts in the app page', async () => {
		await waitForAppWindow()
		await $('button[aria-label="Open hotkeys guide"]').click()
		const hotkeysGuide = $('[role="dialog"]')
		await expect(hotkeysGuide.$('h2')).toHaveText('Hotkeys guide')
		// waitForStable refuses a hidden document, and the app window reports hidden whenever another
		// window covers it, so the dialog's open animation is finished directly before the screenshot.
		await browser.execute(() => {
			for (const animation of document.getAnimations()) {
				if (Number.isFinite(animation.effect?.getComputedTiming().endTime)) animation.finish()
			}
		})
		await expect(hotkeysGuide).toBeDisplayed()

		expect(await browser.execute(() => document.title)).toBe('openlayer')

		await mkdir(artifactsDir, { recursive: true })
		await browser.saveScreenshot(path.join(artifactsDir, 'window-smoke.png'))
	})

	it('keeps the session through a page reload', async () => {
		// Given a value set on the current document, when the page reloads, then the same session
		// drives a fresh document.
		await browser.execute(() => {
			document.body.dataset.e2eBeforeReload = 'true'
		})
		const sessionId = browser.sessionId

		await reloadAppWindow()

		expect(await browser.execute(() => document.body.dataset.e2eBeforeReload ?? 'cleared')).toBe('cleared')
		expect(browser.sessionId).toBe(sessionId)
		await $('button[aria-label="Open hotkeys guide"]').click()
		await expect($('[role="dialog"] h2')).toHaveText('Hotkeys guide')
	})
})
