#!/usr/bin/env node
// Lists the newest feedback from the feedback store (D1 database tracks-feedback, or
// tracks-feedback-staging for the staging copy). Reads only. It needs a Cloudflare API token that
// can read D1, in CLOUDFLARE_API_TOKEN, and the account in CLOUDFLARE_ACCOUNT_ID; it holds no
// secrets itself.
//
//   node scripts/feedback-latest.mjs             newest 20 from the live site
//   node scripts/feedback-latest.mjs 50          newest 50
//   node scripts/feedback-latest.mjs --staging   from the staging copy
//   node scripts/feedback-latest.mjs --json      the rows as JSON
//
// The same read by hand:
//   npx wrangler@4 d1 execute tracks-feedback --remote --command \
//     "SELECT id, created_at, source, rating, message, email, path, build, user_agent, screen FROM feedback ORDER BY id DESC LIMIT 20"
import { spawnSync } from 'node:child_process'

const args = process.argv.slice(2)
const staging = args.includes('--staging')
const asJson = args.includes('--json')
const limit = Math.min(500, Math.max(1, Number(args.find(a => /^\d+$/.test(a)) ?? 20)))
const sql = `SELECT id, created_at, source, rating, topic, response, message, email, path, build, user_agent, screen FROM feedback ORDER BY id DESC LIMIT ${limit}`
const db = staging ? ['tracks-feedback-staging', '--env', 'staging'] : ['tracks-feedback']

const run = spawnSync('npx', ['--yes', 'wrangler@4', 'd1', 'execute', ...db, '--remote', '--json', '--command', sql], {
  encoding: 'utf8',
  env: { ...process.env, WRANGLER_SEND_METRICS: 'false' },
})
if (run.status !== 0) {
  process.stderr.write(run.stderr || run.stdout)
  process.exit(run.status ?? 1)
}
const rows = JSON.parse(run.stdout)[0].results
if (asJson) {
  console.log(JSON.stringify(rows, null, 2))
} else if (!rows.length) {
  console.log('No feedback yet.')
} else {
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]
    const previous = rows[i + 1]
    if (r.source === 'leave' && !r.response && r.message && previous?.source === 'leave' && !previous.response && !previous.message && previous.screen === r.screen && previous.rating === r.rating && Date.parse(r.created_at) - Date.parse(previous.created_at) >= 0 && Date.parse(r.created_at) - Date.parse(previous.created_at) <= 180_000) i++
    console.log(`#${r.id}  ${r.created_at}  ${r.source}  ${r.rating ?? '-'}  ${r.topic ?? '-'}  ${r.path}  build ${r.build}  ${r.screen}`)
    if (r.message) console.log(`  ${r.message.replace(/\n/g, '\n  ')}`)
    if (r.email) console.log(`  reply to: ${r.email}`)
    console.log(`  ${r.user_agent}\n`)
  }
}
