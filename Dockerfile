FROM node:22-slim
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
# --ignore-scripts: nenhuma dependência precisa compilar (better-sqlite3 já traz os binários prontos)
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY . .
# Sem volume configurado, o banco fica em /app/data. Na Railway ele vai automaticamente para o volume.
RUN mkdir -p /app/data
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.js"]
