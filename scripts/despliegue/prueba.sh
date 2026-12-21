#!/usr/bin/env bash
# Prueba en el VPS, sin tocar producción, los commits que se van a desplegar:
#  - backend: compila y muestra el SQL que "prisma db push" aplicaría a la base real (en seco).
#  - frontend: compila con la URL de la API de producción.
#  - extractor: instala dependencias e importa la app, listando sus endpoints.
# Uso: scripts/despliegue/prueba.sh [--backend SHA] [--frontend SHA] [--extractor SHA]
#                                   [--parche-backend ARCHIVO] [--parche-frontend ARCHIVO]
# Los parches (git diff) permiten probar una corrección antes de commitearla.

set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/config.sh"

backend="-" frontend="-" extractor="-" parche_backend="-" parche_frontend="-"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --backend) backend="$2"; shift 2 ;;
    --frontend) frontend="$2"; shift 2 ;;
    --extractor) extractor="$2"; shift 2 ;;
    --parche-backend) parche_backend="$2"; shift 2 ;;
    --parche-frontend) parche_frontend="$2"; shift 2 ;;
    *) sed -n '2,8p' "$0" >&2; exit 1 ;;
  esac
done

if [[ "$backend$frontend$extractor" == "---" ]]; then
  sed -n '2,8p' "$0" >&2
  exit 1
fi

subir_parche() {
  local local_path="$1" nombre="$2"
  if [[ "$local_path" == "-" ]]; then echo "-"; return; fi
  tr -d '\r' < "$local_path" | remoto "cat > /root/$nombre"
  echo "/root/$nombre"
}

remoto_parche_backend="$(subir_parche "$parche_backend" despliegue-parche-backend.patch)"
remoto_parche_frontend="$(subir_parche "$parche_frontend" despliegue-parche-frontend.patch)"

remoto_script prueba.sh "$backend" "$frontend" "$extractor" "$remoto_parche_backend" "$remoto_parche_frontend" "$API"
