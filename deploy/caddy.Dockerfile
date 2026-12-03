FROM caddy:2.11.7-builder AS build
ENV GOTOOLCHAIN=go1.26.11
RUN xcaddy build v2.11.7 \
    --replace github.com/smallstep/certificates=github.com/smallstep/certificates@0626075584ac8cd560bcbe542fa46135ccc18b7e \
    --replace go.step.sm/crypto=go.step.sm/crypto@v0.92.1 \
    --with github.com/mholt/caddy-l4@43be9fd9ad2d5f617b88b37cd2d3c0b58f9e7900 \
    --with github.com/mholt/caddy-ratelimit@5625512f24f6f59d6f64fb3aafe5eecff0b286db
FROM caddy:2.11.7
RUN apk upgrade --no-cache
COPY --from=build /usr/bin/caddy /usr/bin/caddy
USER 1000:1000
