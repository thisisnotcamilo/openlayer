# Toolchain for building openlayer-native on Linux. The source is mounted at run time, so the image
# holds no repo state. Building on Ubuntu 22.04 keeps the packages on glibc 2.35 or older and
# WebKitGTK 4.1.
FROM ubuntu:22.04 AS build

ARG BUN_VERSION=1.4.5
# Matches rust-toolchain.toml, so a build in the mounted repo downloads no second toolchain.
ARG RUST_VERSION=1.98

ENV DEBIAN_FRONTEND=noninteractive \
    RUSTUP_HOME=/opt/rustup \
    CARGO_HOME=/opt/cargo \
    BUN_INSTALL=/opt/bun \
    PATH=/opt/cargo/bin:/opt/bun/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

# Tauri v2 Linux prerequisites, plus libdbus for keyring's Secret Service backend and the tools the
# AppImage bundler shells out to.
RUN apt-get update && apt-get install -y --no-install-recommends \
      build-essential ca-certificates curl wget file git unzip xz-utils pkg-config \
      libwebkit2gtk-4.1-dev libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev \
      libdbus-1-dev desktop-file-utils xdg-utils \
    && rm -rf /var/lib/apt/lists/*

RUN curl -fsSL https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain "$RUST_VERSION" --component clippy --component rustfmt \
    && curl -fsSL https://bun.sh/install | bash -s "bun-v$BUN_VERSION" \
    && mkdir -p "$CARGO_HOME/registry" "$CARGO_HOME/git" \
    && chmod -R a+rwX "$CARGO_HOME" "$RUSTUP_HOME" "$BUN_INSTALL"

# Display servers and a Secret Service for running the e2e suite headless under X11 (Xvfb) and
# Wayland (Weston's headless backend).
# wdio runs its workers under Node; under Bun the expect-webdriverio matchers fail to load.
FROM build AS e2e
ARG NODE_VERSION=26.8.2
RUN curl -fsSL "https://nodejs.org/dist/v$NODE_VERSION/node-v$NODE_VERSION-linux-x64.tar.xz" \
    | tar -xJ -C /usr/local --strip-components=1 --exclude=CHANGELOG.md --exclude=LICENSE --exclude=README.md
RUN apt-get update && apt-get install -y --no-install-recommends \
      xvfb xauth weston dbus dbus-x11 gnome-keyring libsecret-tools procps \
    && rm -rf /var/lib/apt/lists/*
