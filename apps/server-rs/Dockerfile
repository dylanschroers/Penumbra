# The Rust server as a standalone container. Build from the repository root,
# since the binary embeds contracts/*.json and builds against crates/:
#
#   docker build -f apps/server-rs/Dockerfile .

FROM rust:1.96-bookworm AS build
WORKDIR /repo
COPY contracts contracts
COPY crates crates
COPY apps/server-rs apps/server-rs
WORKDIR /repo/apps/server-rs
RUN cargo build --locked --release

FROM debian:bookworm-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates \
  && rm -rf /var/lib/apt/lists/*
COPY --from=build /repo/apps/server-rs/target/release/penumbra-server /usr/local/bin/penumbra-server
RUN useradd --system --home /data penumbra && mkdir /data && chown penumbra /data
USER penumbra
WORKDIR /data
ENV PORT=3000 DB_PATH=/data/server.db
VOLUME /data
EXPOSE 3000 3443
CMD ["penumbra-server"]
