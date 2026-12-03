export const IS_MAC = typeof navigator !== 'undefined' && navigator.platform.toLowerCase().includes('mac')
export const FIND_HOTKEY = IS_MAC ? 'meta+f' : 'ctrl+f'
export const FIND_NEXT_HOTKEY = IS_MAC ? 'meta+g' : 'ctrl+g'
export const FIND_PREV_HOTKEY = IS_MAC ? 'shift+meta+g' : 'shift+ctrl+g'
