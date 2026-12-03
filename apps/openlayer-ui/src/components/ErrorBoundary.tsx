import React from 'react'

import { logger } from '@/lib/logger'

interface Props {
	children: React.ReactNode
	fallback: (props: { error: Error; resetError: () => void }) => React.ReactNode
	componentName: string
}

interface State {
	hasError: boolean
	error?: Error
}

export class ErrorBoundary extends React.Component<Props, State> {
	constructor(props: Props) {
		super(props)
		this.state = { hasError: false }
	}

	static getDerivedStateFromError(error: Error): State {
		return { hasError: true, error }
	}

	componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
		logger.error(`${this.props.componentName} Error:`, error, errorInfo)
	}

	handleReset = () => {
		this.setState({ hasError: false, error: undefined })
	}

	render() {
		if (this.state.hasError) {
			return this.props.fallback({
				error: this.state.error ?? new Error('Unknown error'),
				resetError: this.handleReset,
			})
		}

		return this.props.children
	}
}
