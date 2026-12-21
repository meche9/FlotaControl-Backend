#!/usr/bin/env bash
# Despliega en Coolify el último commit de main de las apps indicadas, siempre en el orden
# extractor -> backend -> frontend, esperando a que cada una termine. Se detiene en el primer fallo.
# Exige un respaldo de las últimas 2 horas (scripts/despliegue/respaldo.sh).
# Uso: scripts/despliegue/desplegar.sh <extractor|backend|frontend>... [--forzar]

set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/config.sh"

forzar=false
pedidas=()
for arg in "$@"; do
  case "$arg" in
    --forzar) forzar=true ;;
    extractor|backend|frontend) pedidas+=("$arg") ;;
    *) sed -n '2,5p' "$0" >&2; exit 1 ;;
  esac
done
if [[ ${#pedidas[@]} -eq 0 ]]; then sed -n '2,5p' "$0" >&2; exit 1; fi

if ! remoto "find $(printf %q /root/backups) -name 'flotacontrol-*.sql.gz' -mmin -120 | grep -q ."; then
  echo "No hay un respaldo de las últimas 2 horas. Corre primero scripts/despliegue/respaldo.sh." >&2
  exit 1
fi

for app in "${APPS[@]}"; do
  [[ " ${pedidas[*]} " == *" $app "* ]] || continue
  echo "=== $app (${REPO[$app]}, main)"
  if ! remoto_script desplegar.sh "${UUID[$app]}" "$forzar"; then
    echo "DETENIDO: el deploy de $app no terminó bien. Las apps siguientes no se desplegaron." >&2
    exit 1
  fi
done
echo "=== fin: ahora corre scripts/despliegue/validar.sh"
