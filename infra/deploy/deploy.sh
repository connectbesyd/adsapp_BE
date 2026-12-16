#!/usr/bin/env bash
# Deploys one image tag on this Droplet (PRD §13.2 step 9). Run on the server
# from infra/deploy, as the deploy user:
#
#   ./deploy.sh staging <tag> [--seed]
#   ./deploy.sh production-app <tag> [--seed]   migrates the database first
#   ./deploy.sh production-worker <tag>         always after production-app
#   ./deploy.sh production-media <tag>          photo Droplet(s), after production-app
#
# --seed (first deploy only, harmless later): categories, pilot area, plan
# levels and the 10 packages; it never changes rows that exist.
# Rolling back = deploying the previous tag. Migrations are not undone, so a
# migration must keep working with the previous image (add first, drop later).
set -euo pipefail

usage() {
  echo "usage: $0 <staging|production-app|production-worker|production-media> <image-tag> [--seed]" >&2
  exit 2
}

target=${1:-}
tag=${2:-}
seed=${3:-}
[[ -n $target && -n $tag ]] || usage
[[ -z $seed || $seed == --seed ]] || usage

here=$(cd "$(dirname "$0")" && pwd)
case $target in
  staging)           dir=$here/staging;    file=compose.yml;        migrate=yes ;;
  production-app)    dir=$here/production; file=compose.app.yml;    migrate=yes ;;
  production-worker) dir=$here/production; file=compose.worker.yml; migrate=no ;;
  production-media)  dir=$here/production; file=compose.media.yml;  migrate=no ;;
  *) usage ;;
esac
worker=no
[[ $target == production-worker || $target == production-media ]] && worker=yes
if [[ $worker == yes && -n $seed ]]; then
  echo "--seed runs with production-app, not a worker" >&2
  exit 2
fi

cd "$dir"
for f in .env api.env; do
  [[ -f $f ]] || { echo "$dir/$f is missing: copy $f.example and fill it in" >&2; exit 1; }
done

# API_IMAGE in .env names the repository; the tag comes from the argument.
repo=$(grep -E '^API_IMAGE=' .env | tail -n1 | cut -d= -f2- | sed -E 's#:[^:/]+$##')
[[ -n $repo ]] || { echo "API_IMAGE is not set in $dir/.env" >&2; exit 1; }
export API_IMAGE="$repo:$tag"

dc() { docker compose -f "$file" "$@"; }

echo "==> $target: $API_IMAGE"
dc --profile tools pull --quiet

if [[ $migrate == yes ]]; then
  echo "==> migrating the database"
  dc --profile tools run --rm migrate
fi
if [[ -n $seed ]]; then
  echo "==> seeding reference data"
  dc --profile tools run --rm seed
fi

echo "==> starting containers"
dc up -d --remove-orphans

if [[ $worker == no ]]; then
  echo -n "==> waiting for the API to be healthy"
  for _ in $(seq 1 30); do
    # Every API container (there may be several) must be healthy.
    mapfile -t ids < <(dc ps -q api)
    status=starting
    if ((${#ids[@]} > 0)); then
      states=$(docker inspect -f '{{.State.Health.Status}}' "${ids[@]}" 2>/dev/null | sort -u)
      [[ $states == healthy ]] && status=healthy || status=${states//$'\n'/,}
    fi
    if [[ $status == healthy ]]; then
      echo " ok"
      break
    fi
    echo -n "."
    sleep 3
  done
  if [[ $status != healthy ]]; then
    echo
    echo "The API is not healthy ($status). Last log lines:" >&2
    dc logs --tail 50 api >&2
    exit 1
  fi
fi

# Keep the disk from filling up with old images.
docker image prune -f >/dev/null
echo "==> done: $target runs $API_IMAGE"
