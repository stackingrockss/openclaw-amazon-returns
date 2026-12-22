# Returns browser image for OpenShell 0.1.12. Chromium runs as the sandbox user;
# OpenShell, not Chromium's own sandbox, confines it (see browser.sh). Debian's
# current Chromium is installed at build time; `returns-browser.sh reset`
# removes the image so the next `up` picks up security updates.
FROM node:24-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54
RUN apt-get update && apt-get install -y --no-install-recommends chromium fonts-liberation fonts-noto-color-emoji ca-certificates libnss3-tools procps curl && rm -rf /var/lib/apt/lists/*
RUN groupadd sandbox && useradd -m -g sandbox -s /bin/bash sandbox
COPY browser.sh /opt/rts/browser.sh
RUN chmod 555 /opt/rts/browser.sh
