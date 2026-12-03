import { type EffectCallback, useEffect } from 'react'

export function useMountEffect(effect: EffectCallback) {
	// eslint-disable-next-line no-restricted-syntax
	useEffect(effect, [])
}
