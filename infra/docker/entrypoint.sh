#!/bin/sh
set -eu
case "${ROLE:-}" in
  api)       exec node /srv/api/dist/main.js ;;
  migrate)   exec node /srv/api/dist/migrate.js ;;
  bootstrap-platform) exec node /srv/api/dist/bootstrap-platform.js ;;
  bootstrap-company) exec node /srv/api/dist/bootstrap-company.js ;;
  ledger-replay) exec node /srv/api/dist/ledger-replay.js "$@" ;;
  demo)      exec node /srv/api/dist/demo.js "$@" ;;
  worker)    exec node /srv/worker/dist/worker.js ;;
  scheduler) exec node /srv/worker/dist/scheduler.js ;;
  *) echo "ROLE must be api, migrate, bootstrap-platform, bootstrap-company, ledger-replay, demo, worker or scheduler (got '${ROLE:-}')" >&2; exit 64 ;;
esac
