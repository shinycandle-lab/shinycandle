import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  build: {
    chunkSizeWarningLimit: 2000,
    // Dos entradas: la web (/) y el panel instalable como app (/panel/)
    rollupOptions: { input: { web: 'index.html', panel: 'panel/index.html' } }
  }
})
