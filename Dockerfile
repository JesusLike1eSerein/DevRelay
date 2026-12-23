FROM node:22-alpine

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY scripts ./scripts

ENV DEVRELAY_TRANSPORT=http
ENV DEVRELAY_MCP_HOST=0.0.0.0
ENV DEVRELAY_MCP_PORT=8787
EXPOSE 8787
CMD ["node", "src/server.mjs"]
