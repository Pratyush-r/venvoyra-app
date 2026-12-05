// Netlify Function: the same Express API as `npm run dev` (server/src/app.js), served at /api/* on the Netlify site.
// netlify.toml redirects /api/* here. Keys (GROQ_API_KEY, GEMINI_API_KEY, SUPABASE_URL, ...) come from the
// site's environment variables in the Netlify dashboard, not from a .env file.
import serverless from 'serverless-http'
import { createApp } from '../src/app.js'

const PREFIX = '/.netlify/functions/api'
let handle
async function getHandler() {
  if (handle) return handle
  const { app } = await createApp()
  app.set('trust proxy', 1) // behind Netlify's proxy
  handle = serverless(app, {
    request(req) {
      // Called directly as /.netlify/functions/api/...: map it back to /api/...
      if (req.url.startsWith(PREFIX)) req.url = '/api' + req.url.slice(PREFIX.length)
      // Rate limits key on the caller's IP; Netlify passes it in a header, not on the socket.
      // serverless-http hands over the body as finished bytes, so express.json() skips it: parse JSON here.
      if (Buffer.isBuffer(req.body) || typeof req.body === 'string') {
        const raw = req.body.toString('utf8')
        if (/json/i.test(req.headers['content-type'] || '')) {
          try { req.body = raw ? JSON.parse(raw) : {} } catch { req.body = undefined }
        } else if (!raw) req.body = undefined
      }
      // serverless-http sets req.ip itself, which hides Express's own; fill it in.
      if (!req.ip) {
        const h = req.headers
        req.ip = h['x-nf-client-connection-ip'] || String(h['x-forwarded-for'] || '').split(',')[0].trim() || '0.0.0.0'
      }
    },
  })
  return handle
}

export const handler = async (event, context) => (await getHandler())(event, context)
