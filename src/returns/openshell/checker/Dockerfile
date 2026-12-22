# Return checker. package-lock.json pins every dependency by hash; none ships in the plugin.
FROM node:24-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54
WORKDIR /checker
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY *.mjs *.proto ./
# The packed plugin's files are readable by their owner only, and COPY keeps that.
RUN chmod a+r package.json *.mjs *.proto
USER node
CMD ["node", "service.mjs"]
