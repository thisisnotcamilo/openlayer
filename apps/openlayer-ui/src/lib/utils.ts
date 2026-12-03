import { type ClassValue, clsx } from 'clsx'
import { twMerge } from 'tailwind-merge'

export function cn(...inputs: ClassValue[]) {
	return twMerge(clsx(inputs))
}

export function isTauri(): boolean {
	return typeof window !== 'undefined' && '__TAURI__' in window
}
