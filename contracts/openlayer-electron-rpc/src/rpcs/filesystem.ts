import * as Schema from 'effect/Schema'

import type { FileMatch as NativeFileMatch } from '../generated/FileMatch.js'
import { describesNative } from './native-binding.js'

export const FilesystemDirectory = Schema.Struct({ name: Schema.String, path: Schema.String })
export type FilesystemDirectory = typeof FilesystemDirectory.Type
export const PathStat = Schema.Struct({ exists: Schema.Boolean, isDirectory: Schema.Boolean, isFile: Schema.Boolean })
export type PathStat = typeof PathStat.Type
export const FileMatch = describesNative<NativeFileMatch>()(
	Schema.Struct({
		path: Schema.String,
		display_path: Schema.String,
		score: Schema.Number,
		matched_indexes: Schema.Array(Schema.Number),
		is_directory: Schema.Boolean,
	}),
)
export type FileMatch = typeof FileMatch.Type
