#!/usr/bin/env bash
# Valida producción después de un deploy:
#  - contenedores corriendo y sin reinicios, con el commit desplegado;
#  - logs del backend (esquema sincronizado y Nest iniciado) y conexión backend -> extractor;
#  - datos idénticos a la foto del último respaldo (filas por tabla y sumas de montos);
#  - URLs públicas y que el bundle del frontend apunte solo a la API de producción.
# Uso: scripts/despliegue/validar.sh [ruta de la foto en el VPS]   (por defecto, la del último respaldo)

set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/config.sh"

remoto_script validar.sh "${1:-ultima}" "${UUID[backend]}" "${UUID[frontend]}" "${UUID[extractor]}" "$WEB" "$API"
