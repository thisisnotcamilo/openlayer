import { createRequire } from 'node:module'
import path from 'node:path'

// Resolve third-party modules from packages/ui so the dumper shares its React, Tiptap and happy-dom copies.
export const requireFromUi = createRequire(path.resolve(import.meta.dir, '../../../../packages/ui/package.json'))

const { Window } = requireFromUi('happy-dom') as typeof import('happy-dom')
const window = new Window({ url: 'http://localhost/' })
for (const key of Object.getOwnPropertyNames(window)) {
	if (!(key in globalThis)) Reflect.set(globalThis, key, Reflect.get(window, key))
}
Reflect.set(globalThis, 'window', window)
Reflect.set(globalThis, 'document', window.document)
Reflect.set(globalThis, 'navigator', window.navigator)
Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
