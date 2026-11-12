FROM node:20-bookworm-slim
WORKDIR /app
COPY backend/package.json backend/package-lock.json ./backend/
RUN cd backend && npm install --omit=dev
COPY frontend/package.json frontend/package-lock.json ./frontend/
RUN cd frontend && npm install
COPY . .
RUN cd frontend && npm run build
COPY deploy/docker-entrypoint.sh /app/deploy/docker-entrypoint.sh
RUN chmod +x /app/deploy/docker-entrypoint.sh
ENV NODE_ENV=production
ENV PORT=3001
ENV SEED_ON_START=false
EXPOSE 3001
CMD ["/app/deploy/docker-entrypoint.sh"]
