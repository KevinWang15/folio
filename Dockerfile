FROM node:26-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build && npm prune --omit=dev --no-audit --no-fund

FROM node:26-bookworm-slim
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
RUN mkdir -p /data/attachments && chown node:node /data/attachments
ARG APP_COMMIT=local
LABEL org.opencontainers.image.source="https://github.com/KevinWang15/folio" \
      org.opencontainers.image.revision="${APP_COMMIT}"
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 ATTACHMENTS_DIR=/data/attachments APP_COMMIT=${APP_COMMIT}
USER node
RUN test -s dist/client/sw.js && test -s dist/client/notification-icon.png
EXPOSE 3000
CMD ["node", "--enable-source-maps", "dist/server/server.js"]
