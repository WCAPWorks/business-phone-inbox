# Business Phone Inbox: portable container image.
# Runs the Next.js app and (separately, via compose/Railway) Postgres + worker.
FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund --cache /tmp/npm-cache

FROM node:22-alpine AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
RUN addgroup -S obp && adduser -S obp -G obp
COPY --from=builder /app/package.json /app/package-lock.json ./
COPY --from=builder /app/node_modules ./node_modules
# code out of the image avoids redistributing it. See THIRD_PARTY_NOTICES.md.
RUN rm -rf node_modules/@neondatabase/auth-ui node_modules/@triplit \
      node_modules/@daveyplate node_modules/ua-parser-js
COPY --from=builder /app/.next ./.next
COPY --from=builder /app/public ./public
COPY --from=builder /app/db ./db
COPY --from=builder /app/next.config.ts ./next.config.ts
# The worker service runs `npm run worker` (tsx over TypeScript source),
# so the runner image must also carry scripts/, lib/ and tsconfig.json.
COPY --from=builder /app/scripts ./scripts
COPY --from=builder /app/lib ./lib
COPY --from=builder /app/tsconfig.json ./tsconfig.json
USER obp
EXPOSE 3000
CMD ["npm", "run", "start"]
