FROM node:24-alpine AS builder
WORKDIR /app
COPY mobile-e2ee ./mobile-e2ee
COPY mobile-relay ./mobile-relay
RUN corepack enable && pnpm --dir mobile-e2ee install && pnpm --dir mobile-e2ee run build \
 && pnpm --dir mobile-relay install && pnpm --dir mobile-relay run build

FROM node:24-alpine
WORKDIR /app
COPY --from=builder /app/mobile-e2ee/package.json ./mobile-e2ee/package.json
COPY --from=builder /app/mobile-e2ee/dist ./mobile-e2ee/dist
COPY --from=builder /app/mobile-relay/package.json ./mobile-relay/package.json
COPY --from=builder /app/mobile-relay/node_modules ./mobile-relay/node_modules
COPY --from=builder /app/mobile-relay/dist ./mobile-relay/dist
EXPOSE 8787
ENTRYPOINT ["node", "/app/mobile-relay/dist/cli.js", "--host", "0.0.0.0", "--port", "8787"]
