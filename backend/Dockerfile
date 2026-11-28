# syntax=docker/dockerfile:1
# VIETBANK PROCUREMENT 360 - API image (multi-stage, non-root)
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
# Hỗ trợ proxy doanh nghiệp: truyền --build-arg HTTPS_PROXY=... và (tuỳ chọn) --secret id=corp_ca,src=<ca.crt>
RUN --mount=type=secret,id=corp_ca,required=false \
    if [ -f /run/secrets/corp_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/corp_ca; fi; \
    npm ci --no-audit --no-fund
COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:22-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
RUN addgroup -S vbp && adduser -S vbp -G vbp \
 && mkdir -p /data/documents && chown vbp:vbp /data/documents
ENV DOCUMENT_STORAGE_DIR=/data/documents
COPY --from=build --chown=vbp:vbp /app/node_modules ./node_modules
COPY --from=build --chown=vbp:vbp /app/dist ./dist
COPY --chown=vbp:vbp package.json ./
COPY --chown=vbp:vbp migrations ./migrations
COPY --chown=vbp:vbp assets ./assets
USER vbp
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/health || exit 1
CMD ["node", "dist/server.js"]
