interface ScopeEntry {
	id: string
	scope: string
	rootDisabled: boolean
	shadowScopes?: readonly string[]
	timestamp: number
	component?: string
}

class ScopeManager {
	private stack: ScopeEntry[] = []
	private listeners = new Set<(stack: ScopeEntry[]) => void>()

	push(entry: ScopeEntry): void {
		this.stack.push(entry)
		this.notifyListeners()
	}

	remove(id: string): void {
		const index = this.stack.findIndex((e) => e.id === id)
		if (index !== -1) {
			this.stack.splice(index, 1)
			this.notifyListeners()
		}
	}

	getActiveScope(): string | null {
		const top = this.stack.at(-1)
		if (top === undefined) return null
		return top.scope
	}

	getStack(): ScopeEntry[] {
		return [...this.stack]
	}

	subscribe(listener: (stack: ScopeEntry[]) => void): () => void {
		this.listeners.add(listener)
		return () => this.listeners.delete(listener)
	}

	private notifyListeners(): void {
		this.listeners.forEach((listener) => listener(this.stack))
	}
}

export const scopeManager = new ScopeManager()
