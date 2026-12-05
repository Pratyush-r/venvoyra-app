import 'dotenv/config'
import { availableProviders } from './lib/llm.js'
import { supabaseAdmin } from './lib/supabase.js'
import { createApp } from './app.js'

const PORT = process.env.PORT || 5000
createApp().then(({ app, loaded }) => app.listen(PORT, () => {
  console.log(`\n  ✦ Venvyora API  → http://localhost:${PORT}/api/health`)
  console.log(`    Supabase: ${supabaseAdmin ? 'connected' : 'DEMO (no env)'}`)
  console.log(`    LLMs:     ${availableProviders().filter((p) => p.enabled).map((p) => p.name).join(', ') || 'none — add a key to .env'}`)
  console.log(`    Features: ${loaded.join(', ') || 'none yet'}\n`)
}))
