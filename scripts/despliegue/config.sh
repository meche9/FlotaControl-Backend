# Configuración común de los scripts de despliegue de FlotaControl.
# Se carga con "source"; no se ejecuta sola.

VPS="${FLOTA_VPS:-root@13.140.141.56}"
WEB="https://mflotacontrol.duckdns.org"
API="https://api.mflotacontrol.duckdns.org/api/v1"
PANEL="https://panel.mflotacontrol.duckdns.org"

APPS=(extractor backend frontend)

declare -A UUID=(
  [extractor]="4wtvs2d2kbpf25izq5lt2cww"
  [backend]="ytntjoigd0rub19xyilpcltw"
  [frontend]="8yaxezx8gra5eovb1mzrxxdi"
)

declare -A REPO=(
  [extractor]="meche9/FlotaControl-Extractor"
  [backend]="meche9/FlotaControl-Backend"
  [frontend]="meche9/FlotaControl-Frontend"
)

DIR_DESPLIEGUE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

remoto() {
  ssh -o BatchMode=yes -o ConnectTimeout=20 "$VPS" "$@"
}

# Ejecuta en el VPS un script de remoto/ (precedido de remoto/comun.sh) pasándole argumentos.
remoto_script() {
  local script="$1"
  shift
  cat "$DIR_DESPLIEGUE/remoto/comun.sh" "$DIR_DESPLIEGUE/remoto/$script" | tr -d '\r' | remoto bash -s -- "$@"
}

if ! remoto true 2>/dev/null; then
  echo "Sin acceso SSH a $VPS. Se necesita una llave autorizada para root (o FLOTA_VPS con otro destino)." >&2
  exit 1
fi
