// Serve both prebuilt ES modules unchanged. Next 14's dev bundler and
// production minifier can break PDF.js when they reprocess these files.
const { copyFileSync, mkdirSync } = require('node:fs')

mkdirSync('public/pdfjs', { recursive: true })
for (const name of ['pdf.min.mjs', 'pdf.worker.min.mjs']) {
  copyFileSync(require.resolve(`pdfjs-dist/legacy/build/${name}`), `public/pdfjs/${name}`)
}
