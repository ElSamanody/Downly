
FROM node:24-bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg \
    curl \
    ca-certificates \
    supervisor \
    && rm -rf /var/lib/apt/lists/*

RUN curl -fL --retry 3 \
    https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux \
    -o /usr/local/bin/yt-dlp \
    && chmod 755 /usr/local/bin/yt-dlp

WORKDIR /app

COPY backend/package*.json ./
RUN npm ci --omit=dev

COPY backend/ ./
COPY docker/supervisord.conf /etc/supervisor/conf.d/downly.conf

ENV NODE_ENV=production
ENV API_HOST=0.0.0.0
ENV YTDLP_PATH=/usr/local/bin/yt-dlp
ENV FFMPEG_PATH=/usr/bin/ffmpeg
ENV FFPROBE_PATH=/usr/bin/ffprobe
ENV FFMPEG_LOCATION=/usr/bin
ENV WORKER_PORT=5001

EXPOSE 10000

CMD ["supervisord", "-n"]
