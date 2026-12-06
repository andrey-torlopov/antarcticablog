FROM node:24.22.3-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5
RUN mkdir -p /srv/account /state && chown node:node /state
WORKDIR /srv/account
COPY --chown=node:node account/server.mjs account/publications.mjs account/admin.mjs ./
COPY account/demo/ ./demo/
COPY data/current/media/vostok-2017.jpg /atlas-data/current/media/vostok-2017.jpg
COPY data/current/catalog.json /atlas-data/current/catalog.json
USER node
EXPOSE 8090
HEALTHCHECK --interval=10s --timeout=3s --start-period=5s CMD node -e "fetch('http://127.0.0.1:8090/api/account/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node","server.mjs"]
