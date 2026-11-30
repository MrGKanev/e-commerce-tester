FROM mcr.microsoft.com/playwright:v1.65.1-noble AS dependencies
ENV VISUAL_ENVIRONMENT=playwright-1.65.1-noble

WORKDIR /app

RUN npm install -g pnpm@12.21.0

# Keep downloaded packages across lockfile or package manifest changes.
COPY package.json pnpm-lock.yaml* pnpm-workspace.yaml ./
RUN --mount=type=cache,id=e-commerce-tester-pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile

# Tailwind scans web/ and the explicit @source paths in tailwind.input.css.
# Unrelated application and documentation changes should not rebuild CSS.
FROM dependencies AS css
COPY web/ ./web/
COPY checks/ ./checks/
# Keep this list in sync with the scripts referenced by @source below.
COPY scripts/update-history.js scripts/check-modern-web-entry.js scripts/check-shared-visits.js scripts/check-visit-groups.js scripts/check-optimization-batch2.js scripts/check-workflow-optimization.js ./scripts/
RUN sed -n "s/^@source '\([^']*\)';$/\1/p" web/tailwind.input.css | \
    while IFS= read -r source; do \
      test -e "web/$source" || { printf 'Missing Tailwind source: %s\n' "$source" >&2; exit 1; }; \
    done
RUN pnpm build:css

FROM dependencies AS runtime

# Optional local OCR; changing this does not invalidate dependency installation.
ARG INSTALL_OCR=0
RUN if [ "$INSTALL_OCR" = "1" ]; then \
      apt-get update && apt-get install -y --no-install-recommends tesseract-ocr tesseract-ocr-eng tesseract-ocr-bul && \
      rm -rf /var/lib/apt/lists/*; \
    fi

COPY . .
COPY --from=css /app/web/tailwind.css ./web/tailwind.css

CMD ["pnpm", "test"]
