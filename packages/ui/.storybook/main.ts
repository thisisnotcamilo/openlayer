import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import type { StorybookConfig } from '@storybook/react-vite'
import tailwindcss from '@tailwindcss/vite'
import { mergeConfig } from 'vite'

// Storybook compiles this file to CommonJS, where a top-level `__dirname` declaration makes Node load it as ESM.
const configDir = dirname(fileURLToPath(import.meta.url))

const config: StorybookConfig = {
	stories: ['../src/**/*.stories.@(js|jsx|mjs|ts|tsx)', '../storybook/**/*.stories.@(js|jsx|mjs|ts|tsx)'],
	addons: ['@chromatic-com/storybook', '@storybook/addon-docs', '@storybook/addon-a11y', '@storybook/addon-themes'],
	framework: {
		name: '@storybook/react-vite',
		options: {},
	},
	viteFinal: async (config) => {
		return mergeConfig(config, {
			plugins: [tailwindcss()],
			resolve: {
				alias: {
					'@openlayer/ui': resolve(configDir, '../src'),
					'@/lib/utils': resolve(configDir, '../src/lib/utils'),
				},
			},
		})
	},
}

export default config
