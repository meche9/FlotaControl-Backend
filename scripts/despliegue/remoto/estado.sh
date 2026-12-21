for uuid in "$@"; do
  c="$(contenedor "$uuid")"
  if [ -z "$c" ]; then
    echo "$uuid sin-contenedor detenido -"
    continue
  fi
  docker inspect -f "$uuid {{.Config.Image}} {{.State.Status}} {{.RestartCount}}" "$c"
done
