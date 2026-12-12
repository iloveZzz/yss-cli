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
    ].join('\n') + '\n',
  )
  process.exit(0)
}

const port = Number(values.port ?? process.env.YSS_RELAY_PORT ?? '8787')
const host = values.host ?? process.env.YSS_RELAY_HOST ?? '127.0.0.1'
const relayToken = values['relay-token'] ?? process.env.YSS_RELAY_TOKEN ?? undefined

const relay = await startYssRelayServer({ host, port, relayToken })
process.stdout.write(
  JSON.stringify({
    status: 'listening',
    zeroKnowledge: true,
    hostWsUrl: relay.hostWsUrl,
    mobileWsUrl: relay.mobileWsUrl,
    healthUrl: `${relay.origin}/healthz`,
  }) + '\n',
)

const stop = () => {
  void relay.close().finally(() => process.exit(0))
}
process.once('SIGINT', stop)
process.once('SIGTERM', stop)
