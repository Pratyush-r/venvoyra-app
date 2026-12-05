import express from 'express'
import cors from 'cors'
import helmet from 'helmet'
import rateLimit from 'express-rate-limit'
import aiRoutes from './routes/ai.js'
import dataRoutes, { allowTables } from './routes/data.js'
import { readdirSync, existsSync } from 'node:fs'
import mlRoutes from './routes/ml.js'
import { availableProviders } from './lib/llm.js'
import { supabaseAdmin } from './lib/supabase.js'

/**
 * The Express app, without listening: index.js listens on a port (local, Render), netlify/functions/api.mjs wraps it as a
 * Netlify Function. Feature folders are found on disk, so the function ships server/src with its layout intact.
 * @returns {{ app: import('express').Express, loaded: string[] }}
 */
export async function createApp() {
  const app = express()
  app.use(helmet())
  app.use(cors({ origin: process.env.CLIENT_ORIGIN?.split(',') || true }))
  app.use(express.json({ limit: '10mb' })) // statement imports post ~1,000 rows at a time
  app.use('/api/ai', rateLimit({ windowMs: 60_000, limit: 60 })) // protect your free-tier keys during the demo

  app.get('/api/health', (_req, res) =>
    res.json({ ok: true, supabase: Boolean(supabaseAdmin), llm: availableProviders().filter((p) => p.enabled).map((p) => p.name), features: loaded })
  )
  app.use('/api/ai', aiRoutes)
  app.use('/api/ml', mlRoutes)
  app.use('/api/data', dataRoutes)

  // ── features: every folder in src/features with an index.js is mounted at /api/<id> ──
  // Folders starting with "_" are templates and are skipped.
  const loaded = []
  for (const dir of readdirSync(new URL('./features/', import.meta.url))) {
    if (dir.startsWith('_') || !existsSync(new URL(`./features/${dir}/index.js`, import.meta.url))) continue
    const f = (await import(`./features/${dir}/index.js`)).default
    if (!f || f.disabled) continue
    app.use(`/api/${f.id || dir}`, f.router)
    allowTables(f.tables)
    loaded.push(f.id || dir)
  }

  app.use((err, _req, res, _next) => {
    console.error(err)
    res.status(err.status || 500).json({ error: err.message || 'Server error' })
  })

  return { app, loaded }
}
