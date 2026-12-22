# One image, three roles (api | worker | scheduler), selected by the ROLE env var (BRS 7).
FROM node:24-bookworm-slim AS build
RUN corepack enable
WORKDIR /app
COPY . .
RUN pnpm install --frozen-lockfile \
 && pnpm --filter "@northgate/api..." --filter "@northgate/worker..." build \
 && pnpm --filter @northgate/api --prod deploy /out/api \
 && pnpm --filter @northgate/worker --prod deploy /out/worker

FROM node:24-bookworm-slim
ENV NODE_ENV=production
WORKDIR /srv
COPY --from=build /out/api ./api
COPY --from=build /out/worker ./worker
# the Country Pack manifest is data the demo seed installs (it is not code and not read by the api itself)
COPY --from=build /app/platform/country-packs /srv/country-packs
COPY infra/docker/entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh
USER node
ENV ROLE=api
ENV COUNTRY_PACK_DIR=/srv/country-packs
EXPOSE 3000
# RB-26: the api role answers /health; the worker and scheduler have no HTTP port, so they report healthy while the process runs
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD [ "$ROLE" != "api" ] || node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
ENTRYPOINT ["/entrypoint.sh"]
