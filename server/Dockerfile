FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
# No graphics card here: skip onnxruntime's 400 MB of CUDA files, and drop what it ships for Windows and Mac.
ENV ONNXRUNTIME_NODE_INSTALL_CUDA=skip
RUN npm ci && rm -rf node_modules/onnxruntime-node/bin/napi-v*/win32 node_modules/onnxruntime-node/bin/napi-v*/darwin
COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

# The model that finds stored things by meaning (src/ai/embed.ts): 113 MB, Apache 2.0, pinned and checked.
# If it can't be fetched the server still builds and runs, and finds things by their words only.
FROM node:22-slim AS meaning
WORKDIR /models
COPY scripts/fetch-model.mjs ./
RUN mkdir meaning && node fetch-model.mjs meaning

FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=meaning /models/meaning ./models/meaning
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
USER node
CMD ["node", "dist/index.js"]
