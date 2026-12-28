# Public bike-nav routing image: the pinned Valhalla engine with the bicycle graph and
# elevation baked in, so a revision is immutable (engine + data) and starts with no volume.
# Build context is staged by routing/cloudrun/prepare.sh (never commit it: ODbL-derived data).
ARG VALHALLA_IMAGE=ghcr.io/valhalla/valhalla:3.9.3
FROM ${VALHALLA_IMAGE}
COPY data/ /data/
EXPOSE 8002
# Two worker threads per instance; Cloud Run adds instances for load (capped by --max-instances).
ENTRYPOINT ["valhalla_service", "/data/valhalla.json", "2"]
