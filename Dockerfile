FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npx vite build

FROM node:24-alpine
WORKDIR /app
# The server runs TypeScript directly, and yaml is its only runtime package.
COPY --from=build /app/node_modules/yaml node_modules/yaml
COPY --from=build /app/dist dist
COPY package.json cli.ts LICENSE ./
COPY server server
COPY shared shared
RUN mkdir data && chown node:node data
ENV HOST=0.0.0.0 FLOWPROBE_HOST_GATEWAY=host.docker.internal
USER node
VOLUME /app/data
EXPOSE 4455
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --start-interval=1s \
  CMD ["node", "-e", "fetch('http://127.0.0.1:4455/api/state').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "server/index.ts"]
