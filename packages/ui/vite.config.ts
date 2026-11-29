/// <reference types="vitest/config" />
import path from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import {defineConfig} from 'vite'

import {acknowledgements} from './acknowledgements/plugin'

// https://vitejs.dev/config/

// Termux uses Android/Bionic, where sharp's native libvips binary is unavailable.
// The Android preview does not need SVG thumbnail conversion; desktop builds keep it.
const imageToolsPlugin =
	process.env.UMBREL_TERMUX_UI === '1'
		? undefined
		: (await import('vite-imagetools')).imagetools({
				include: /src\\/features\\/files\\/assets\\/file-items-thumbnails\\/[^?]+\\.svg(\\?.*)?$/,
			})


export default defineConfig({
	plugins: [
		tailwindcss(),
		// React Compiler automatically memoizes components, hooks, and expressions
		// at build time. No need to manually add useMemo/useCallback/React.memo.
		// useMemo/useCallback can still be used as escape hatches for precise control.
		// If a component behaves unexpectedly, add "use no memo" directive to opt it out.
		react({
			babel: {
				plugins: ['babel-plugin-react-compiler'],
			},
		}),
		...(imageToolsPlugin ? [imageToolsPlugin] : []),
		// The Tabler icons reach the build as a copy in public/ (see copy-tabler-icons)
		acknowledgements({extra: ['@tabler/icons']}),
	],
	// Vite 4.4.8+ blocks requests from unrecognized hosts to prevent DNS rebinding attacks.
	// Allow all hosts since the dev server runs inside a local Docker container and is
	// accessed via dynamic *.local hostnames (e.g. umbrel-dev.local, umbrel-dev-apps.local).
	// This only affects the dev server, not production builds.
	server: {
		allowedHosts: true,
		// In Android/Termux the UI can run as a separate Vite process while
		// the compatibility backend listens on localhost:3001. Keep the same
		// origin for tRPC and forward WebSocket upgrades as well.
		proxy: {
			'/trpc': {
				target: process.env.UMBREL_API_ORIGIN || 'http://127.0.0.1:3001',
				changeOrigin: true,
				ws: true,
			},
		},
	},
	resolve: {
		alias: {
			'@/': `${path.resolve(__dirname, 'src')}/`,
		},
	},
	build: {
		// Kept apart from the files copied from public/assets, which keep their names when
		// they change: the server only caches this directory's content-hashed files forever
		assetsDir: 'assets/build',
		rollupOptions: {
			// Build separate HTML entrypoints while keeping their shared dependencies
			// in one set of chunks. The server chooses which document to serve, so the
			// restricted app-auth origin never has to select an entrypoint at runtime.
			input: {
				dashboard: path.resolve(__dirname, 'index.html'),
				appAuth: path.resolve(__dirname, 'app-auth/index.html'),
			},
			output: {
				minifyInternalExports: true,
				manualChunks: {
					// remeda: ['remeda'],
					// motion: ['framer-motion'],
					// bignumber: ['bignumber.js'],
					// other: ['react-helmet-async', 'react-error-boundary'],
					// toaster: ['sonner'],
					react: ['react', 'react-dom'],
					i18n: ['i18next', 'react-i18next', 'i18next-browser-languagedetector', 'i18next-http-backend'],
					fetch: ['@tanstack/react-query', '@trpc/react-query', '@trpc/client'],
					css: ['tailwind-merge', 'clsx'],
					reactRouter: ['react-router-dom'],
					dev: ['@tanstack/react-query-devtools', 'react-json-tree'],
					// sorter: ['match-sorter'],
					// icons: ['react-icons', 'lucide-react'],
					// qr: ['react-qr-code'],
					// pin: ['rci'],
					colorThief: ['colorthief'],
				},
			},
		},
	},
	test: {
		// Node.js 25+ defines its own localStorage global, which is undefined without
		// --localstorage-file and hides jsdom's localStorage in Vitest 4.
		execArgv: ['--no-experimental-webstorage'],
		// noVNC only declares a `browser` entry, which Vitest's resolver ignores
		alias: [{find: /^@novnc\/novnc$/, replacement: '@novnc/novnc/lib/rfb.js'}],
	},
})
