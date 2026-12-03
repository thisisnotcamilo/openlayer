import { fileURLToPath, URL } from 'node:url'

import babel from '@rolldown/plugin-babel'
import tailwindcss from '@tailwindcss/vite'
import { devtools } from '@tanstack/devtools-vite'
import { tanstackRouter } from '@tanstack/router-plugin/vite'
import viteReact, { reactCompilerPreset } from '@vitejs/plugin-react'
import { defineConfig, loadEnv, type PluginOption } from 'vite'

const repoRoot = fileURLToPath(new URL('../..', import.meta.url)).replace(/\/+$/, '')
const env = { ...loadEnv(process.env.NODE_ENV ?? 'development', repoRoot, ''), ...process.env }

const plugins: PluginOption[] = [
	// TanStack devtools starts an event bus server on port 42069 by default.
	// Use a unique port to avoid conflicts with other vite servers (e.g. storybook).
	devtools({
		eventBusConfig: {
			port: Number(env.OPENLAYER_UI_TANSTACK_DEVTOOLS_PORT) || 42070,
		},
	}),
	tanstackRouter({
		target: 'react',
		autoCodeSplitting: true,
		quoteStyle: 'single',
		semicolons: false,
	}),
	viteReact(),
	babel({ presets: [reactCompilerPreset()] }),
	tailwindcss(),
]

export default defineConfig({
	base: '/',
	plugins,
	resolve: {
		dedupe: ['react', 'react-dom'],
		alias: {
			'@': fileURLToPath(new URL('./src', import.meta.url)),
		},
	},
	server: {
		host: '127.0.0.1',
		port: Number(env.OPENLAYER_UI_PORT) || 3000,
		strictPort: true,
	},
	build: {
		sourcemap: process.env.NODE_ENV === 'production',
		rollupOptions: {
			output: {
				sourcemapExcludeSources: true,
			},
		},
	},
	worker: {
		// Pierre's highlighter worker imports its wasm chunk, which needs
		// module workers; the default iife format rejects code-splitting.
		format: 'es',
	},
	envDir: '../../',
})
