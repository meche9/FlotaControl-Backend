BACKEND_SHA="$1"
FRONTEND_SHA="$2"
EXTRACTOR_SHA="$3"
PARCHE_BACKEND="$4"
PARCHE_FRONTEND="$5"
API_URL="$6"

RUIDO='^debconf|Update available|major update|pris\.ly|Run the following|npm i |^[│┌└]|^[[:space:]]*$'

montaje_parche() {
  if [ "$1" != "-" ]; then echo "-v $1:/parche.patch:ro"; fi
}

if [ "$BACKEND_SHA" != "-" ]; then
  echo "=== BACKEND $BACKEND_SHA"
  BACK="$(contenedor ytntjoigd0rub19xyilpcltw)"
  docker run --rm --network "container:$BACK" \
    -e DATABASE_URL="$(docker exec "$BACK" printenv DATABASE_URL)" -e SHA="$BACKEND_SHA" \
    $(montaje_parche "$PARCHE_BACKEND") node:24-bookworm-slim sh -c '
apt-get update -qq >/dev/null && apt-get install -y -qq git ca-certificates openssl >/dev/null 2>&1
cd /tmp && git clone -q https://github.com/meche9/FlotaControl-Backend app && cd app && git checkout -q "$SHA" || exit 0
if [ -f /parche.patch ]; then git apply /parche.patch && echo "parche aplicado:$(git diff --shortstat)"; fi
PM=$(node -p "require(\"./package.json\").packageManager || \"pnpm@10.29.3\"")
corepack enable >/dev/null 2>&1 && corepack prepare "$PM" --activate >/dev/null 2>&1
if ! pnpm install --frozen-lockfile >/tmp/i.log 2>&1; then echo "BACKEND FALLO (install)"; tail -20 /tmp/i.log; exit 0; fi
if pnpm prisma generate >/tmp/g.log 2>&1 && pnpm build >/tmp/b.log 2>&1; then echo "BACKEND OK"; else echo "BACKEND FALLO"; tail -30 /tmp/g.log /tmp/b.log; fi
echo "--- SQL que aplicaria prisma db push al arrancar (en seco, no se ejecuta):"
pnpm -s prisma migrate diff --from-url "$DATABASE_URL" --to-schema-datamodel prisma/schema --script
' 2>&1 | grep -vE "$RUIDO"
fi

if [ "$FRONTEND_SHA" != "-" ]; then
  echo "=== FRONTEND $FRONTEND_SHA"
  docker run --rm -e SHA="$FRONTEND_SHA" -e VITE_API_URL="$API_URL" \
    $(montaje_parche "$PARCHE_FRONTEND") node:24-bookworm-slim sh -c '
apt-get update -qq >/dev/null && apt-get install -y -qq git ca-certificates >/dev/null 2>&1
cd /tmp && git clone -q https://github.com/meche9/FlotaControl-Frontend app && cd app && git checkout -q "$SHA" || exit 0
if [ -f /parche.patch ]; then git apply /parche.patch && echo "parche aplicado:$(git diff --shortstat)"; fi
PM=$(node -p "require(\"./package.json\").packageManager || \"pnpm@9.15.9\"")
corepack enable >/dev/null 2>&1 && corepack prepare "$PM" --activate >/dev/null 2>&1
if ! pnpm install --frozen-lockfile >/tmp/i.log 2>&1; then echo "FRONTEND FALLO (install)"; tail -20 /tmp/i.log; exit 0; fi
if pnpm build >/tmp/f.log 2>&1; then echo "FRONTEND OK"; else echo "FRONTEND FALLO"; tail -30 /tmp/f.log; fi
' 2>&1 | grep -vE "$RUIDO"
fi

if [ "$EXTRACTOR_SHA" != "-" ]; then
  echo "=== EXTRACTOR $EXTRACTOR_SHA"
  docker run --rm -e SHA="$EXTRACTOR_SHA" python:3.12-slim sh -c '
apt-get update -qq >/dev/null && apt-get install -y -qq git >/dev/null 2>&1
cd /tmp && git clone -q https://github.com/meche9/FlotaControl-Extractor app && cd app && git checkout -q "$SHA" || exit 0
if ! pip install -q -r requirements.txt >/tmp/p.log 2>&1; then echo "EXTRACTOR FALLO (pip)"; tail -20 /tmp/p.log; exit 0; fi
python -c "import main; print(\"EXTRACTOR OK, endpoints:\", \" \".join(sorted(main.app.openapi()[\"paths\"])))" 2>&1 || echo "EXTRACTOR FALLO"
' 2>&1 | grep -vE "$RUIDO|WARNING: Running pip|notice"
fi

rm -f /root/despliegue-parche-backend.patch /root/despliegue-parche-frontend.patch
