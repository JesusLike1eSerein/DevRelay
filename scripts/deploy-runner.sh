#!/bin/sh
set -eu
. "$(dirname "$0")/deployment-name.sh"
mode="$1"
case "$mode" in test|production) ;; *) exit 2;; esac
# Reuse the existing fixed Node image instead of installing Node in every job.
node_json() {
 operation="$1"
 docker run --rm -i --network none --read-only --cap-drop ALL --user node \
  -e "DEVRELAY_JSON_COMMAND=$operation" -e "DEVRELAY_DEPLOY_MODE=$mode" \
  -e CI_COMMIT_SHA -e CI_RUNNER_ID -e DEVRELAY_RUNNER_HOST \
  -e DEVRELAY_DEPLOY_CONTAINER -e DEVRELAY_DEPLOY_IMAGE_ID \
  -e DEVRELAY_TESTED_SHA -e DEVRELAY_DEPLOY_PORT \
  node:22.19.0-alpine node --input-type=module -e "$(cat "$(dirname "$0")/deployment-json.mjs")"
}
node_json config < "$DEVRELAY_CONFIG" > devrelay-deploy-options.txt
{
 IFS= read -r port
 IFS= read -r container_port
 IFS= read -r health_path
} < devrelay-deploy-options.txt
name="$(deployment_name "$CI_PROJECT_ID" "$mode")"
docker load --input image.docker.tar
if [ "$mode" = production ]; then
  node_json source < devrelay-tested-source.json > devrelay-tested-image.txt
  {
   IFS= read -r tested
   IFS= read -r expected
  } < devrelay-tested-image.txt
else
  tested="$CI_COMMIT_SHA"
fi
image="devrelay-$CI_PROJECT_ID:sha-$tested"
image_id="$(docker image inspect --format '{{.Id}}' "$image")"
if [ "$mode" = production ]; then
 [ "$image_id" = "$expected" ] || { echo "Tested image identity mismatch"; exit 1; }
fi
if [ "$mode" = production ]; then
 docker run --rm -i --read-only --cap-drop ALL --user node \
  -e DEVRELAY_VERIFY_PRODUCTION=1 -e DEVRELAY_AUTOMATION_TOKEN -e GITLAB_TOKEN \
  -e CI_COMMIT_SHA -e CI_COMMIT_BRANCH \
  node:22.19.0-alpine node --input-type=module -e "$(cat "$(dirname "$0")/verify-production.mjs")" < "$DEVRELAY_CONFIG"
fi
previous=""
if docker container inspect "$name" >/dev/null 2>&1; then
 owner="$(docker inspect --format '{{index .Config.Labels "devrelay.project"}}' "$name")"
 [ "$owner" = "$CI_PROJECT_ID" ] || { echo 'Refusing to replace an unowned container'; exit 1; }
 previous="$name-previous-$CI_JOB_ID"
 docker stop "$name"
 docker rename "$name" "$previous"
fi
restore_previous() {
 docker rm -f "$name" >/dev/null 2>&1 || true
 if [ -n "$previous" ]; then docker rename "$previous" "$name"; docker start "$name" >/dev/null; fi
}
trap restore_previous EXIT
docker run -d --restart unless-stopped --name "$name" --label "devrelay.project=$CI_PROJECT_ID" --label "devrelay.commit=$tested" -p "$port:$container_port" "$image"
runner_host="$(docker info --format '{{.Name}}')"
export DEVRELAY_RUNNER_HOST="$runner_host"
health=failed
for attempt in 1 2 3 4 5 6 7 8 9 10; do
 if docker run --rm --network "container:$name" -e "URL=http://127.0.0.1:$container_port$health_path" node:22.19.0-alpine node -e 'fetch(process.env.URL).then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))'; then health=passed; break; fi
 sleep 2
done
[ "$health" = passed ] || { echo 'Deployed container failed its real health check; restoring previous version'; exit 1; }
trap - EXIT
if [ -n "$previous" ]; then docker rm "$previous" >/dev/null; fi
export DEVRELAY_DEPLOY_MODE="$mode" DEVRELAY_DEPLOY_CONTAINER="$name" DEVRELAY_DEPLOY_IMAGE_ID="$image_id" DEVRELAY_TESTED_SHA="$tested" DEVRELAY_DEPLOY_PORT="$port"
node_json report < "$DEVRELAY_CONFIG" > devrelay-deployment.json
cat devrelay-deployment.json
