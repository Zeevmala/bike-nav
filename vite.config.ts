import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { glyphsPlugin } from './scripts/basemap/glyphs.ts'

export default defineConfig({
  plugins: [react(), glyphsPlugin()],
})
