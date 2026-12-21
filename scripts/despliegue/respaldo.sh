#!/usr/bin/env bash
# Respalda la base flotacontrol en el VPS y guarda una "foto" de los datos
# (filas por tabla y suma de cada columna DECIMAL) para compararla después del deploy.
# Uso: scripts/despliegue/respaldo.sh [etiqueta]     p. ej. respaldo.sh antes-deploy-184bd15

set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/config.sh"

etiqueta="${1:-manual}"
if [[ ! "$etiqueta" =~ ^[A-Za-z0-9._-]+$ ]]; then
  echo "La etiqueta solo admite letras, números, punto, guion y guion bajo." >&2
  exit 1
fi

remoto_script respaldo.sh "$etiqueta"
