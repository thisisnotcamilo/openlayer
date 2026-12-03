import { useNavigate } from '@tanstack/react-router'

import { handleDeepLinkUrl } from '@/domains/deep-links/handler'
import { useMountEffect } from '@/hooks/useMountEffect'
import { onDeepLink, takePendingDeepLink } from '@/integrations/desktop/deep-links'
import { logger } from '@/lib/logger'

import { useHorizontalTabs } from './horizontal-tabs/HorizontalTabsProvider'

export function DeepLinkHandler() {
	const navigate = useNavigate()
	const { isAvailable: areHorizontalTabsAvailable, openIncomingDestination } = useHorizontalTabs()
	const handleLink = (url: string) => {
		handleDeepLinkUrl(
			url,
			({ href }) => void navigate({ href }),
			areHorizontalTabsAvailable ? openIncomingDestination : undefined,
		)
	}

	useMountEffect(() => {
		let disposed = false
		let removeListener: (() => void) | null = null
		const removeDeepLinkListener = () => {
			const listener = removeListener
			removeListener = null
			listener?.()
		}
		void onDeepLink((link) => {
			if (!disposed) handleLink(link.url)
		})
			.then((unlisten) => {
				if (unlisten === null) return
				if (disposed) unlisten()
				else removeListener = unlisten
			})
			.catch((error: unknown) => {
				logger.error('[DeepLink] Failed to drain pending deep link:', error)
			})
		const drainPendingLinks = async () => {
			while (!disposed) {
				const link = await takePendingDeepLink()
				if (link === null) return
				handleLink(link.url)
			}
		}
		void drainPendingLinks().catch((error: unknown) => {
			logger.error('[DeepLink] Failed to drain pending deep link:', error)
		})

		return () => {
			disposed = true
			removeDeepLinkListener()
		}
	})

	return null
}
