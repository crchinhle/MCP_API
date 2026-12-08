#!/usr/bin/env bash
set -euo pipefail

revision=${1:?Pass the Git SHA verified by CI}
[[ $revision =~ ^[0-9a-f]{40}$ ]] || { echo 'Expected a full Git SHA.' >&2; exit 1; }

cd /srv/emukey
exec 9>"$(git rev-parse --git-path emukey-vps-deploy.lock)"
flock -n 9 || { echo 'A release is already running on this VPS.' >&2; exit 1; }

if [[ -n $(git status --porcelain --untracked-files=no) ]]; then
  echo 'The VPS checkout has tracked changes. Review them before deploying.' >&2
  exit 1
fi

git fetch --no-tags origin refs/heads/main
if [[ $(git rev-parse FETCH_HEAD) != "$revision" ]]; then
  echo 'This workflow was superseded by a newer revision of main.'
  printf 'EMUKEY_SUPERSEDED %s\n' "$revision"
  exit 0
fi

compose() {
  # The workflow sends this script via SSH stdin. Compose run can drain that
  # stream even when -T disables tty allocation.
  docker compose --project-name emukey -f docker-compose.yml -f /etc/emukey/compose.vps.yml "$@" </dev/null
}

provider_demo_endpoint='https://emukey.app/provider-demo/receive'
provider_demo_providers='/etc/emukey/provider-demo-providers'
provider_demo_runtime='/etc/emukey/provider-demo.runtime.env'
provider_demo_env='/etc/emukey/provider-demo.env'
if [[ -f $provider_demo_providers ]]; then
  provider_demo_env='/etc/emukey/provider-demo.managed.env'
fi

provider_demo_compose() {
  PROVIDER_DEMO_ENV_FILE="$provider_demo_env" \
    docker compose --project-name emukey -f docker-compose.yml -f /etc/emukey/compose.vps.yml \
      -f docker-compose.provider-demo.yml "$@" </dev/null
}

prepare_provider_demo() {
  local settings
  settings=$(mktemp /etc/emukey/.provider-demo.XXXXXX) || return
  if ! compose run --rm -T --no-deps --pull never api node provider-demo/check-integrations.mjs \
      "$provider_demo_endpoint" prepare "$(<"$provider_demo_providers")" >"$settings"; then
    rm -f -- "$settings"
    return 1
  fi
  mv -f -- "$settings" "$provider_demo_runtime"
}

activate_provider_demo() {
  if [[ -f $provider_demo_providers ]]; then
    [[ -f $provider_demo_env ]] || { echo 'Missing /etc/emukey/provider-demo.managed.env' >&2; return 1; }
    prepare_provider_demo || return
  elif [[ ! -f $provider_demo_env ]]; then
    return 0
  fi
  if [[ -f /etc/emukey/provider-demo-db.env ]]; then
    provider_demo_compose up --detach --no-deps --wait --wait-timeout 90 provider-demo-db || return
  fi
  provider_demo_compose up --detach --no-deps --no-build --pull never --wait --wait-timeout 90 provider-demo || return
  curl --fail --silent --show-error --retry 3 --retry-delay 2 --max-time 15 \
      'https://emukey.app/provider-demo/activate' | grep -F 'name="licenseKey"' >/dev/null || return
  if [[ -f $provider_demo_providers ]]; then
    compose run --rm -T --no-deps --pull never --env-from-file "$provider_demo_runtime" api \
      node provider-demo/check-integrations.mjs "$provider_demo_endpoint" apply
  elif [[ -f /etc/emukey/provider-demo-release-check ]]; then
    compose exec -T worker node provider-demo/check-integrations.mjs "$provider_demo_endpoint"
  fi
}

services=(api worker web)
stable_revision=$(git rev-parse HEAD)
started_update=0

check_public() {
  local content_type
  content_type=$(curl --fail --silent --show-error --retry 6 --retry-all-errors --retry-delay 3 \
    --retry-max-time 40 --connect-timeout 5 --max-time 10 \
    --header 'Cache-Control: no-cache' --output /dev/null --write-out '%{content_type}' "$1") || return
  if [[ $content_type != "$2"* ]]; then
    echo "Unexpected content type at $1. Expected $2." >&2
    return 1
  fi
}

activate() {
  compose up --detach --no-deps --force-recreate --no-build --pull never --wait --wait-timeout 120 "${services[@]}"
}

verify_running_images() {
  local service container expected_image running_image
  for service in "${services[@]}"; do
    container=$(compose ps --quiet "$service") || return
    expected_image=$(docker image inspect --format '{{.Id}}' "emukey-$service:latest") || return
    if [[ -z $container || $container == *$'\n'* ]]; then
      echo "Expected one running $service container." >&2
      return 1
    fi
    running_image=$(docker inspect --format '{{.Image}}' "$container") || return
    if [[ $running_image != "$expected_image" ]]; then
      echo "$service is running $running_image instead of $expected_image." >&2
      return 1
    fi
  done
}

rollback_on_failure() {
  local deploy_status=$?
  trap - EXIT
  if (( deploy_status == 0 )); then return; fi
  trap '' HUP INT TERM
  echo "Deployment failed. Restoring checkout $stable_revision and the previous images." >&2
  if ! git switch --detach "$stable_revision"; then
    echo 'Rollback failed while restoring the previous Git revision.' >&2
    exit "$deploy_status"
  fi
  local service
  for service in "${services[@]}"; do
    if ! docker image tag "emukey-$service:vps-previous" "emukey-$service:latest"; then
      echo "Rollback failed while restoring the $service image." >&2
      exit "$deploy_status"
    fi
  done
  if (( started_update )); then
    # Online indexes are compatible with the previous images. Rollback checks readiness.
    if activate && verify_running_images && check_public 'https://emukey.app/api/v1/health/ready' application/json; then
      echo 'Rollback restored the previous release.' >&2
    else
      echo 'Rollback did not pass readiness. Inspect the VPS before retrying.' >&2
    fi
  fi
  exit "$deploy_status"
}

# Save the images backing the current containers before Compose overwrites its build tags.
compose config --quiet
for service in "${services[@]}"; do
  container=$(compose ps --all --quiet "$service")
  [[ -n $container && $container != *$'\n'* ]] || { echo "Expected one existing $service container." >&2; exit 1; }
  image_id=$(docker inspect --format '{{.Image}}' "$container")
  docker image tag "$image_id" "emukey-$service:vps-previous"
done

trap rollback_on_failure EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

git switch --detach "$revision"
compose config --quiet
compose build "${services[@]}"
# DATABASE_URL for index maintenance must be a direct PostgreSQL session connection.
compose run --rm -T --no-deps api node dist/entrypoints/database/migrate.js --apply
compose run --rm -T --no-deps api node dist/entrypoints/database/apply-indexes.js
compose run --rm -T --no-deps api node --input-type=module -e '
  const { ServiceTermsContent } = await import("./dist/platform/terms/service-terms-content.js");
  await new ServiceTermsContent().onModuleInit();
  const { databaseCliLogger, withDatabase } = await import("./dist/platform/database/database-cli.js");
  const { verifyBeforeIndexRetirement } = await import("./dist/platform/database/verify-baseline-database.js");
  await withDatabase(async (database) => {
    await database.query("BEGIN READ ONLY");
    try {
      const report = await verifyBeforeIndexRetirement(database);
      databaseCliLogger.info({ event: "database.verified", report }, "Baseline database verification completed");
    } finally {
      await database.query("ROLLBACK");
    }
  });
'
compose run --rm -T --no-deps web caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile

started_update=1
activate
verify_running_images
check_public 'https://emukey.app/api/v1/health/ready' application/json
check_public 'https://emukey.app/' text/html
worker=$(compose ps --quiet worker)
[[ -n $worker && $(docker inspect --format '{{.State.Status}} {{.RestartCount}}' "$worker") == 'running 0' ]]
activate_provider_demo
# Commit the release before optional cleanup. Retirement rechecks the baseline
# under the maintenance lock and leaves replacement unique indexes in place.
trap - EXIT HUP INT TERM
if ! compose run --rm -T --no-deps api node dist/entrypoints/database/apply-indexes.js --retire; then
  echo 'Deployment passed verification. Retired database index cleanup failed and can be retried.' >&2
fi
echo "Deployed and verified $revision. Previous Git revision: $stable_revision."
printf 'EMUKEY_DEPLOYED %s\n' "$revision"
