import { createConnection } from 'node:net'

const socket = createConnection({
  host: '127.0.0.1',
  port: Number(process.env.YSS_PI_ACP_PORT),
})
socket.once('connect', () => {
  socket.write(`${process.env.YSS_PI_ACP_TICKET}\n`)
  process.stdin.pipe(socket)
})
socket.pipe(process.stdout)
socket.once('error', () => {
  process.exitCode = 1
  process.stdin.destroy()
})
socket.once('close', () => process.stdin.destroy())
