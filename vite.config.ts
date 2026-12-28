import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { glyphsPlugin } from './scripts/basemap/glyphs.ts'

// The 3D ride needs public/ride.pmtiles (`npm run build:ride`). Whether it was built is fixed at
// build time, so a build without it has no ride button and never asks the server for the file.
const rideTiles = existsSync(fileURLToPath(new URL('./public/ride.pmtiles', import.meta.url)))

export default defineConfig({
  plugins: [react(), glyphsPlugin()],
  define: { __RIDE_TILES_BUILT__: JSON.stringify(rideTiles) },
})
