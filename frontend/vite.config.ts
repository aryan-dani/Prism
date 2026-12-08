import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const expoTarget = process.env.EXPO_API_PROXY || 'http://127.0.0.1:8095'

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8000',
        changeOrigin: true,
      },
      '/expo-api': {
        target: expoTarget,
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/expo-api/, '') || '/',
      },
    },
  },
})
