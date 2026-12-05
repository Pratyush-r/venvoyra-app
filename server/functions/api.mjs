// Netlify Function (v2, ES module): the same Express API as `npm run dev` (server/src/app.js), served at /api/*.
// Keys (GROQ_API_KEY, GEMINI_API_KEY, SUPABASE_URL, ...) come from the site's environment variables in the Netlify
// dashboard, not from a .env file.
import serverless from 'serverless-http'
import { createApp } from '../src/app.js'

export const config = { path: '/api/*' }

let handle
async function express() {
  if (handle) return handle
  // Netlify bundles this file, so name the feature folders by their place in the deploy (server/src/features).
  const { app } = await createApp({ featuresDir: new URL('../src/features/', import.meta.url) })
  app.set('trust proxy', 1) // behind Netlify's proxy
  handle = serverless(app, {
    request(req) {
      // serverless-http hands over the body as finished bytes, so express.json() skips it: parse JSON here.
      if (Buffer.isBuffer(req.body) || typeof req.body === 'string') {
        const raw = req.body.toString('utf8')
        if (/json/i.test(req.headers['content-type'] || '')) {
          try { req.body = raw ? JSON.parse(raw) : {} } catch { req.body = undefined }
        } else if (!raw) req.body = undefined
      }
      // serverless-http sets req.ip itself, which hides Express's own; fill it in for the rate limits.
      if (!req.ip) {
        const h = req.headers
        req.ip = h['x-nf-client-connection-ip'] || String(h['x-forwarded-for'] || '').split(',')[0].trim() || '0.0.0.0'
      }
    },
  })
  return handle
}

// Web Request in, Express through serverless-http, Web Response out.
export default async (request, context) => {
  const url = new URL(request.url)
  const hasBody = !['GET', 'HEAD'].includes(request.method)
  const bytes = hasBody ? Buffer.from(await request.arrayBuffer()) : null
  const headers = Object.fromEntries(request.headers)
  if (context?.ip && !headers['x-nf-client-connection-ip']) headers['x-nf-client-connection-ip'] = context.ip
  const out = await (await express())({
    httpMethod: request.method,
    path: url.pathname,
    rawUrl: request.url,
    queryStringParameters: Object.fromEntries(url.searchParams),
    multiValueQueryStringParameters: Object.fromEntries([...url.searchParams.keys()].map((k) => [k, url.searchParams.getAll(k)])),
    headers,
    multiValueHeaders: {},
    body: bytes && bytes.length ? bytes.toString('base64') : null,
    isBase64Encoded: Boolean(bytes && bytes.length),
  }, {})
  const res = new Headers()
  for (const [k, v] of Object.entries(out.headers ?? {})) res.set(k, String(v))
  for (const [k, vs] of Object.entries(out.multiValueHeaders ?? {})) for (const v of vs) res.append(k, String(v))
  const body = out.body == null ? null : out.isBase64Encoded ? Buffer.from(out.body, 'base64') : out.body
  return new Response(request.method === 'HEAD' || [204, 304].includes(out.statusCode) ? null : body, { status: out.statusCode, headers: res })
}
