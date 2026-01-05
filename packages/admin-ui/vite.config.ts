import path from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// https://vite.dev/config/
export default defineConfig({
	plugins: [react(), tailwindcss()],
	envPrefix: ['VITE_', 'TOOL_'],
	resolve: {
		alias: {
			'@': path.resolve(__dirname, './src'),
		},
		dedupe: ['react', 'react-dom'],
	},
	optimizeDeps: {
		include: ['react', 'react-dom', 'lucide-react'],
	},
	server: {
		proxy: {
			'/admin': {
				target: 'http://127.0.0.1:18420',
				changeOrigin: true,
			},
			'/health': {
				target: 'http://127.0.0.1:18420',
				changeOrigin: true,
			},
		},
	},
});
