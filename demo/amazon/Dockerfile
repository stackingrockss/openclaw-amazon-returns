# The demo lab: its own Docker daemon, OpenShell and the mock site, with no route out.
FROM docker:28.5.2-dind AS engine
FROM node:24-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54
RUN apt-get update && apt-get install -y --no-install-recommends iptables iproute2 curl openssl ca-certificates procps kmod && rm -rf /var/lib/apt/lists/*
COPY --from=engine /usr/local/bin/ /opt/docker/
COPY openshell/ /opt/openshell/
ENV PATH=/opt/openshell:/opt/docker:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
