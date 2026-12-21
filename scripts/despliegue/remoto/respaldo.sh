ETIQUETA="$1"
set -e
mkdir -p "$DIR_RESPALDOS" && chmod 700 "$DIR_RESPALDOS"
BASE="$DIR_RESPALDOS/flotacontrol-$(date -u +%Y%m%d-%H%M%S)-$ETIQUETA"
F="$BASE.sql.gz"

docker exec "$DB_CONTENEDOR" sh -c 'mysqldump -uroot -p"$MYSQL_ROOT_PASSWORD" --single-transaction --routines --triggers --set-gtid-purged=OFF --databases flotacontrol 2>/dev/null' | gzip > "$F"
chmod 600 "$F"
foto_datos > "$BASE.foto.txt"
chmod 600 "$BASE.foto.txt"

tablas_db="$(grep -c ' filas' "$BASE.foto.txt")"
tablas_dump="$(zcat "$F" | grep -c '^CREATE TABLE')"
completo="$(zcat "$F" | tail -1 | grep -q 'Dump completed' && echo si || echo NO)"

echo "respaldo: $F ($(du -h "$F" | cut -f1))"
echo "foto de datos: $BASE.foto.txt"
echo "integridad gzip: $(gzip -t "$F" && echo ok)"
echo "tablas en la base: $tablas_db, en el respaldo: $tablas_dump"
echo "termina completo: $completo"
grep -E '^(guias_viajes|conductores|clientes|vehiculos|rutas|usuarios|nominas) filas' "$BASE.foto.txt" | tr '\t' ' ' | paste -sd ',' | sed 's/,/, /g'

if [ "$completo" != si ] || [ "$tablas_db" != "$tablas_dump" ]; then
  echo "RESPALDO INVALIDO: no desplegar." >&2
  exit 1
fi
echo "RESPALDO OK"
