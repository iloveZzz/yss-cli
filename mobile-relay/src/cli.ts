#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { startYssRelayServer } from './relay-server.js'

const { values } = parseArgs({
  args: process.argv.slice(2),
  options: {
    host: { type: 'string' },
    port: { type: 'string' },
    'relay-token': { type: 'string' },
    help: { type: 'boolean' },
  },
})

if (values.help) {
  process.stdout.write(
    [
      'YSS Zero-Knowledge E2EE Relay (yss-relay)',
      'Usage: yss-relay [--host 0.0.0.0] [--port 8787] [--relay-token <secret>]',
      'Public: YSS_RELAY_PUBLIC=1 YSS_RELAY_DATABASE=/data/relay.sqlite (Node.js 24)',
      'YSS_RELAY_TRUST_PROXY=1 only behind a proxy overwriting X-Real-IP',
    ].join('\n') + '\n',
  )
  process.exit(0)
}

function flag(name: string) {
  const value = process.env[name]
  if (value !== undefined && value !== '1' && value !== '0') throw new Error('Expected 0 or 1 for ' + name)
  return value === '1'
}
const port = Number(values.port ?? process.env.YSS_RELAY_PORT ?? '8787')
const host = values.host ?? process.env.YSS_RELAY_HOST ?? '127.0.0.1'
const relayToken = values['relay-token'] ?? process.env.YSS_RELAY_TOKEN ?? undefined

const relay = await startYssRelayServer({
  host,
  port,
  relayToken,
  publicMode: flag('YSS_RELAY_PUBLIC'),
  databasePath: process.env.YSS_RELAY_DATABASE,
  trustProxy: flag('YSS_RELAY_TRUST_PROXY'),
})
process.stdout.write(
  JSON.stringify({
    status: 'listening',
    zeroKnowledge: true,
    hostWsUrl: relay.hostWsUrl,
    mobileWsUrl: relay.mobileWsUrl,
    pairWsUrl: relay.pairWsUrl,
    healthUrl: `${relay.origin}/healthz`,
  }) + '\n',
)

const stop = () => {
  void relay.close().finally(() => process.exit(0))
}
process.once('SIGINT', stop)
process.once('SIGTERM', stop)
