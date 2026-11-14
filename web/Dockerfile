FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm install
COPY . .
RUN npm run build

FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production DATA_DIR=/data
COPY --from=build /app ./
EXPOSE 3000
# Sobe o Next.js (UI + BFF) e o worker da fila no mesmo container.
CMD ["npm", "start"]
