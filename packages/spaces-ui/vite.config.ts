import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { defineConfig } from 'vite';

const spacesUiPort = Number(process.env.SPACES_UI_PORT ?? '5174');

// https://vite.dev/config/
export default defineConfig({
	plugins: [react(), tailwindcss()],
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
		port: spacesUiPort,
		proxy: {
			'/api': {
				target: 'http://127.0.0.1:7421',
				changeOrigin: true,
			},
			'/health': {
				target: 'http://127.0.0.1:7421',
				changeOrigin: true,
			},
		},
	},
	preview: {
		port: spacesUiPort,
	},
});
