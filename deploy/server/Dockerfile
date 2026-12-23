FROM node:22-alpine

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY src ./src
COPY scripts ./scripts

USER node
ENV NODE_ENV=production
ENV DEVRELAY_TRANSPORT=http
ENV DEVRELAY_MCP_HOST=0.0.0.0
ENV DEVRELAY_MCP_PORT=8787
EXPOSE 8787
CMD ["node", "src/server.mjs", "--http"]
