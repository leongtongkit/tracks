import { resolve } from 'node:path'
import { defineConfig } from 'vite'

export default defineConfig({
  // the singing voice's worker is a module, so it can load the engine on demand
  worker: { format: 'es' },
  build: {
    target: 'es2022',
    // the chord model's small DSP-plan files stay files (served and cached one
    // at a time), not base64 data URIs packed into the worker chunk
    assetsInlineLimit: filePath => (filePath.includes('lv-chordia') ? false : undefined),
    rollupOptions: {
      output: { entryFileNames: chunk => chunk.name === 'coffee-site' ? 'assets/coffee-site.js' : 'assets/[name]-[hash].js' },
      input: {
        'coffee-site': resolve(__dirname, 'src/feedback/coffee-site.ts'),
        main: resolve(__dirname, 'index.html'),
        studio: resolve(__dirname, 'studio.html'),
        embed: resolve(__dirname, 'embed.html'),
        synth: resolve(__dirname, 'synth.html'),
        live: resolve(__dirname, 'live.html'),
        styletile: resolve(__dirname, 'styletile.html'),
        sheet: resolve(__dirname, 'sheet-music.html'),
        feedback: resolve(__dirname, 'feedback.html'),
        thanks: resolve(__dirname, 'thanks.html'),
      },
    },
  },
})
