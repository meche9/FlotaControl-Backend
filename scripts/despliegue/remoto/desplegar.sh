APP_UUID="$1"
FORZAR="$2"

tinker() {
  docker exec coolify php artisan tinker --execute="$1" 2>/dev/null
}

DEP="$(tinker "\$a = App\Models\Application::where('uuid', '$APP_UUID')->firstOrFail(); \$u = (string) new Visus\Cuid2\Cuid2(); queue_application_deployment(application: \$a, deployment_uuid: \$u, force_rebuild: $FORZAR); echo \$u;" | tr -d '[:space:]')"
if [ -z "$DEP" ]; then
  echo "No se pudo encolar el deploy."
  exit 1
fi
echo "deploy encolado: $DEP"

ESTADO=""
for _ in $(seq 1 120); do
  ESTADO="$(tinker "echo App\Models\ApplicationDeploymentQueue::where('deployment_uuid', '$DEP')->value('status');" | tr -d '[:space:]')"
  case "$ESTADO" in finished|failed|cancelled*) break ;; esac
  sleep 15
done
echo "[$(date -u +%H:%M:%S) UTC] estado: $ESTADO"

tinker "\$d = App\Models\ApplicationDeploymentQueue::where('deployment_uuid', '$DEP')->first(); echo collect(json_decode(\$d->logs, true))->filter(fn(\$l) => empty(\$l['hidden']))->pluck('output')->implode(PHP_EOL);" \
  | grep -E "commit sha|Rolling update completed|failed|error TS|ERROR|Error:" | cut -c1-220 | tail -15

C="$(docker ps --filter "name=$APP_UUID" --format '{{.Names}}' | head -1)"
[ -n "$C" ] && echo "corriendo ahora: $(docker inspect -f '{{.Config.Image}}' "$C" | sed 's/.*://')"

[ "$ESTADO" = finished ]
