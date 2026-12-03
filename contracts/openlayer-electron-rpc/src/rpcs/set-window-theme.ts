import * as Schema from 'effect/Schema'

// 'system' hands the choice back to the OS, so the renderer's prefers-color-scheme follows it again.
export const WindowTheme = Schema.Union([Schema.Literal('light'), Schema.Literal('dark'), Schema.Literal('system')])
export type WindowTheme = typeof WindowTheme.Type
