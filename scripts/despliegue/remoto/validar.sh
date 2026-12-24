FOTO="$1"
BACK_UUID="$2"
FRONT_UUID="$3"
EXT_UUID="$4"
WEB="$5"
API="$6"
problemas=0
falla() { echo "  FALLA: $*"; problemas=$((problemas + 1)); }

echo "--- contenedores"
for par in "backend:$BACK_UUID" "frontend:$FRONT_UUID" "extractor:$EXT_UUID"; do
  c="$(contenedor "${par#*:}")"
  if [ -z "$c" ]; then falla "${par%%:*} sin contenedor"; continue; fi
  linea="$(docker inspect -f '{{.State.Status}} reinicios={{.RestartCount}} commit={{.Config.Image}}' "$c")"
  echo "  ${par%%:*}: ${linea/commit=*:/commit=}"
  case "$linea" in "running reinicios=0 "*) ;; *) falla "${par%%:*} no está estable" ;; esac
done

echo "--- backend"
B="$(contenedor "$BACK_UUID")"
logs="$(docker logs "$B" 2>&1 | sed 's/\x1b\[[0-9;]*m//g')"
grep -qE "in sync with (your|the) Prisma schema" <<< "$logs" && echo "  esquema sincronizado" || falla "los logs no muestran el esquema sincronizado con Prisma"
grep -q "Nest application successfully started" <<< "$logs" && echo "  Nest iniciado" || falla "Nest no inició"
grep -iE "data loss|ERROR" <<< "$logs" | tail -3 | sed 's/^/  log: /'
docker exec "$B" node -e '
const u = process.env.EXTRACTOR_URL;
fetch(u + "/openapi.json").then(r => r.json())
  .then(j => console.log("  backend -> extractor OK:", Object.keys(j.paths).join(" ")))
  .catch(e => { console.log("  FALLA: backend -> extractor", e.message); process.exit(1); });
' || problemas=$((problemas + 1))

echo "--- datos"
if [ "$FOTO" = ultima ]; then
  FOTO="$(ls -t "$DIR_RESPALDOS"/*.foto.txt 2>/dev/null | head -1)"
fi
if [ -z "$FOTO" ] || [ ! -f "$FOTO" ]; then
  falla "no hay foto de datos para comparar (corre respaldo.sh antes del deploy)"
else
  echo "  comparando con $FOTO"
  foto_datos > /tmp/foto-actual.txt
  awk -F '\t' '
    NR == FNR { antes[$1] = $2; next }
    { visto[$1] = 1
      if ($1 ~ /^(refresh_tokens|password_reset_tokens) /) { if (antes[$1] != $2) print "sesion\t" $1 "\t" antes[$1] "\t" $2 }
      else if (!($1 in antes)) print "nueva\t" $1 "\t" $2
      else if (antes[$1] != $2) print "cambio\t" $1 "\t" antes[$1] "\t" $2 }
    END { for (k in antes) if (!(k in visto)) print "falta\t" k "\t" antes[k] }
  ' "$FOTO" /tmp/foto-actual.txt | sort > /tmp/foto-diferencias.txt
  rm -f /tmp/foto-actual.txt
  if grep -q '^nueva' /tmp/foto-diferencias.txt; then
    echo "  tablas o columnas nuevas (esperable si el esquema las agrega):"
    awk -F '\t' '$1 == "nueva" { print "    + " $2 " = " $3 }' /tmp/foto-diferencias.txt
  fi
  awk -F '\t' '$1 == "sesion" { print "  sesiones de usuarios (no cuenta como cambio): " $2 " " $3 " -> " $4 }' /tmp/foto-diferencias.txt
  if grep -qE '^(cambio|falta)' /tmp/foto-diferencias.txt; then
    falla "datos distintos a la foto (por el deploy o por alguien editando en la app o en phpMyAdmin; revisar antes de seguir):"
    awk -F '\t' '$1 == "cambio" { print "    " $2 ": antes " $3 ", ahora " $4 } $1 == "falta" { print "    " $2 ": ya no existe (antes " $3 ")" }' /tmp/foto-diferencias.txt
  else
    echo "  filas y sumas existentes idénticas"
  fi
  rm -f /tmp/foto-diferencias.txt
fi

echo "--- público"
codigo() { curl -s -o /dev/null -w '%{http_code}' --max-time 20 "$1"; }
[ "$(codigo "$WEB/")" = 200 ] && echo "  $WEB 200" || falla "$WEB no responde 200"
[ "$(codigo "$API/auth/profile")" = 401 ] && echo "  $API responde (401 sin token)" || falla "$API/auth/profile no responde 401"
bundle="$(curl -s --max-time 20 "$WEB/" | grep -oE 'assets/index-[^"]+\.js' | head -1)"
if [ -n "$bundle" ]; then
  urls="$(curl -s --max-time 30 "$WEB/$bundle" | grep -oE 'https?://(localhost|127\.0\.0\.1):[0-9]+[^`"'"'"' ]*|https?://[a-zA-Z0-9.:-]+/api/v1' | sort -u)"
  if [ "$urls" = "$API" ]; then echo "  bundle apunta solo a $API"; else falla "bundle con URLs de API inesperadas: $(echo $urls)"; fi
else
  falla "no se encontró el bundle del frontend"
fi

echo "---"
if [ "$problemas" -eq 0 ]; then echo "VALIDACION OK"; else echo "VALIDACION CON $problemas PROBLEMA(S)"; exit 1; fi
