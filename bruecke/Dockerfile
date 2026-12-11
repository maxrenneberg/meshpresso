# Meshpresso-Brücke: Webchat + WebSocket für die App + Push, Funkgerät am USB des Raspi.
FROM node:22-bookworm-slim
WORKDIR /srv
COPY bruecke/package.json package.json
RUN npm install --omit=dev --no-audit --no-fund && npm cache clean --force
COPY app/src/mesh app/src/mesh
COPY webchat/server.js webchat/strom.js webchat/bruecke.js webchat/
COPY webchat/static webchat/static
# app/src/mesh liegt eine Ebene tiefer als package.json – Node findet /srv/node_modules von dort aus
ENV PORT=8099 DATEN=/daten MESH_SERIELL=auto
CMD ["node", "webchat/server.js"]
