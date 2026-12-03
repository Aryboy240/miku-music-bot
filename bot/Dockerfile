FROM node:24-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production
# yt-dlp + ffmpeg for SoundCloud (see src/soundcloud.ts). yt-dlp updates itself on each start, since
# SoundCloud/YouTube changes break old versions
RUN apk add --no-cache python3 ffmpeg \
 && wget -qO /usr/local/bin/yt-dlp https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp \
 && chmod 755 /usr/local/bin/yt-dlp && chown node /usr/local/bin/yt-dlp
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
USER node
EXPOSE 8090
CMD ["sh", "-c", "yt-dlp -U >/dev/null 2>&1; exec node dist/index.js"]
