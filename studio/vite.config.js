import fs from 'node:fs'
import { defineConfig } from 'vite'
import { createStudio } from './server/studio.mjs'

/**
 * `npm run dev` is the page with live reload and the same /api as the real service: the map's API,
 * setup, and the engine when its port is free. The phone's door and the timetable are left to the
 * real service, so working on the page never starts a helper script.
 *
 * `BOTYARD_DEMO=1 npm run dev` is the same page on the made-up sample yard (as `npm run demo`), in a
 * throwaway home: the way to work on the page's look without touching a real yard.
 */
const api = () => ({
  name: 'botyard-api',
  async configureServer(server) {
    const demo = process.env.BOTYARD_DEMO === '1'
    // When a file the server is made of changes, Vite makes the new dev server before it closes the old one. The old
    // engine has to let go of its port first, or the new page comes up with no engine behind it.
    await globalThis.botyardDevStudio?.close().catch(() => {})
    const studio = await createStudio(demo ? { demo: true, lenient: true } : { phone: false, timetable: false, lenient: true })
    globalThis.botyardDevStudio = studio
    server.middlewares.use(studio.middleware)
    server.httpServer?.once('close', () => { if (globalThis.botyardDevStudio === studio) { globalThis.botyardDevStudio = null; studio.close() } })
  },
})

/** Where a folder really is, or the folder itself when it is not there yet. */
const linked = (folder) => { try { return fs.realpathSync(folder) } catch { return folder } }

export default defineConfig({
  plugins: [api()],
  // PORT lets a second copy run alongside the first without a flag on the command line.
  // In a worktree node_modules is a link to the main checkout's (tools/link-node-modules.mjs): the fonts in it are
  // served from where the link points, which the dev server only does for a folder it was told about.
  server: { port: Number(process.env.PORT) || 5274, strictPort: false, fs: { allow: ['.', linked('node_modules')] } },
  // Relative asset paths: the page is also opened from a folder served under a prefix (the phone test bay serves it at
  // /bay/<run>/), where /assets/... would 404 and leave the page a blank dark screen.
  base: './',
  build: { target: 'esnext' },
})
