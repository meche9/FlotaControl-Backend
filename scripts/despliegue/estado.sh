#!/usr/bin/env bash
# Compara el último commit de main de cada repo con la versión que corre en producción.
# Uso: scripts/despliegue/estado.sh

set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/config.sh"

prod="$(remoto_script estado.sh "${UUID[extractor]}" "${UUID[backend]}" "${UUID[frontend]}")"

printf "%-10s %-9s %-9s %-10s %-10s %s\n" APP MAIN PROD CONTENEDOR REINICIOS ESTADO
for app in "${APPS[@]}"; do
  main="$(git ls-remote "https://github.com/${REPO[$app]}" refs/heads/main | cut -c1-7)"
  read -r _ imagen estado reinicios <<< "$(grep "^${UUID[$app]} " <<< "$prod" || echo "- - - -")"
  sha="${imagen##*:}"
  sha="${sha:0:7}"
  if [[ "$main" == "$sha" ]]; then resumen="al dia"; else resumen="PENDIENTE"; fi
  printf "%-10s %-9s %-9s %-10s %-10s %s\n" "$app" "$main" "$sha" "$estado" "$reinicios" "$resumen"
done
