# Funciones comunes para los scripts que corren dentro del VPS.

set -uo pipefail

DB_CONTENEDOR="g6hsdrgyauc7xtfwk1anlggv"
DIR_RESPALDOS="/root/backups"

contenedor() {
  docker ps --filter "name=$1" --format '{{.Names}}' | head -1
}

mysql_db() {
  docker exec -i "$DB_CONTENEDOR" sh -c 'mysql -uroot -p"$MYSQL_ROOT_PASSWORD" -N flotacontrol 2>/dev/null'
}

# Filas de cada tabla y suma de cada columna DECIMAL, ordenado: sirve para comparar antes y después.
foto_datos() {
  mysql_db <<'SQL' | (cat; echo ';') | mysql_db | sort
SET SESSION group_concat_max_len = 1000000;
SELECT GROUP_CONCAT(q SEPARATOR ' UNION ALL ') FROM (
  SELECT CONCAT('SELECT ''', TABLE_NAME, ' filas'', CONCAT(COUNT(*)) FROM `', TABLE_NAME, '`') AS q
  FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = 'flotacontrol' AND TABLE_TYPE = 'BASE TABLE'
  UNION ALL
  SELECT CONCAT('SELECT ''', TABLE_NAME, '.', COLUMN_NAME, ' suma'', CONCAT(IFNULL(SUM(`', COLUMN_NAME, '`), 0)) FROM `', TABLE_NAME, '`')
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = 'flotacontrol' AND DATA_TYPE = 'decimal'
) t;
SQL
}
