FROM node:22.22.2-bookworm@sha256:62e4daa6819762bbd3072af77cc282ab72c631c4aed30dd7980192babaf385b3 AS node
FROM docker:29.2.1-cli@sha256:cab69e2d0a1a2ea9a1ce1060252f439e83483ae41ec09317aecb33b08a0656a5 AS docker
FROM mcr.microsoft.com/playwright:v1.63.0-noble@sha256:eff16c30e6f3f4af0a03fa4b706120d5e9b0891c344a27d64559aff5900a4a27 AS verify

COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
RUN ln -sf ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
    && ln -sf ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx \
    && apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl git jq procps \
    && rm -rf /var/lib/apt/lists/*

# GitHub CLI from its own release, pinned: the distribution's gh (2.45) has no `gh api --slurp`, which the pull request gate uses
# (app/scripts/pr-kind.ts).
ARG TARGETARCH
ARG GH_VERSION=2.92.0
RUN case "$TARGETARCH" in \
      amd64) checksum=b57848131bdf0c229cd35e1f2a51aa718199858b2e728410b37e89a428943ec4 ;; \
      arm64) checksum=c2248526dd0160c08d3fccca2332c3c1a07c15a78b23978e77735f1b5a18cfee ;; \
      *) exit 1 ;; \
    esac \
    && curl --fail --silent --show-error --location --retry 3 -o /tmp/gh.tar.gz \
       "https://github.com/cli/cli/releases/download/v${GH_VERSION}/gh_${GH_VERSION}_linux_${TARGETARCH}.tar.gz" \
    && echo "$checksum  /tmp/gh.tar.gz" | sha256sum -c \
    && tar -xzf /tmp/gh.tar.gz -C /tmp \
    && install -m 0755 "/tmp/gh_${GH_VERSION}_linux_${TARGETARCH}/bin/gh" /usr/local/bin/gh \
    && rm -rf /tmp/gh.tar.gz "/tmp/gh_${GH_VERSION}_linux_${TARGETARCH}" \
    && gh --version

# Six test workers on eight cores: measured on 2026-12-07 (docs/decisions.md), 245 s against 345 s at two on four.
ENV CI=true VITEST_MAX_WORKERS=6
COPY run-verify.sh /usr/local/bin/trip-ci-verify

FROM verify AS runner
COPY --from=docker /usr/local/bin/docker /usr/local/bin/docker
ARG TARGETARCH
ARG RUNNER_VERSION=2.338.2
RUN case "$TARGETARCH" in \
      amd64) arch=x64; checksum=baebf204307bac6193480852732f0aba2ae97b6c5597c244f4d5558390147c40 ;; \
      arm64) arch=arm64; checksum=670adb2f268fe21dcbb58b3db0e0aa9d5b3bddfe2c651481336e561ff86de945 ;; \
      *) exit 1 ;; \
    esac \
    && curl --fail --silent --show-error --location --retry 3 -o /tmp/runner.tar.gz \
       "https://github.com/actions/runner/releases/download/v${RUNNER_VERSION}/actions-runner-linux-${arch}-${RUNNER_VERSION}.tar.gz" \
    && echo "$checksum  /tmp/runner.tar.gz" | sha256sum -c \
    && mkdir /opt/actions-runner \
    && tar -xzf /tmp/runner.tar.gz -C /opt/actions-runner \
    && rm /tmp/runner.tar.gz

COPY runner-entry.sh /usr/local/bin/trip-ci-runner
COPY runner-guard.sh /usr/local/bin/trip-ci-job-guard
COPY runner-hook.sh /usr/local/bin/trip-ci-job-start.sh
ENV RUNNER_ALLOW_RUNASROOT=1 ACTIONS_RUNNER_HOOK_JOB_STARTED=/usr/local/bin/trip-ci-job-start.sh
