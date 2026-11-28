import { resolve } from 'node:path'
import { defineConfig } from 'vite'

export default defineConfig({
  // the singing voice's worker is a module, so it can load the engine on demand
  worker: { format: 'es' },
  build: {
    target: 'es2022',
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        studio: resolve(__dirname, 'studio.html'),
        embed: resolve(__dirname, 'embed.html'),
        synth: resolve(__dirname, 'synth.html'),
        styletile: resolve(__dirname, 'styletile.html'),
        sheet: resolve(__dirname, 'sheet-music.html'),
        feedback: resolve(__dirname, 'feedback.html'),
      },
    },
  },
})
