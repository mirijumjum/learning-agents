# Self-hosted GitHub Actions runner with the devfactory-action tool.
# Pin the version in production (https://github.com/actions/runner/releases), for example:
#   docker compose build --build-arg RUNNER_IMAGE=ghcr.io/actions/actions-runner:<version> runner
ARG RUNNER_IMAGE=ghcr.io/actions/actions-runner:latest
FROM ${RUNNER_IMAGE}

USER root
RUN apt-get update \
 && apt-get install -y --no-install-recommends git python3 ca-certificates \
 && rm -rf /var/lib/apt/lists/*

COPY deploy/github/devfactory_action.py /usr/local/bin/devfactory-action
COPY deploy/images/runner-entrypoint.sh /usr/local/bin/runner-entrypoint
RUN chmod 755 /usr/local/bin/devfactory-action /usr/local/bin/runner-entrypoint \
 && mkdir -p /runner-state /home/runner/_work \
 && chown runner:runner /runner-state /home/runner/_work \
 && chmod 700 /runner-state

USER runner
WORKDIR /home/runner
ENTRYPOINT ["/usr/local/bin/runner-entrypoint"]
