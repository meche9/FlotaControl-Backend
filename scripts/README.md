# Despliegue de FlotaControl

`deploy.sh` publica en producción el último commit de `main` de cada app, usando la API de Coolify.

## Requisitos

- Bash con `curl` (Linux, macOS o Git Bash en Windows).
- Un token de Coolify con permisos **deploy** y **read**:
  1. Entrar a https://panel.mflotacontrol.duckdns.org
  2. **Keys & Tokens → API tokens → Create**, marcar solo `deploy` y `read`.
  3. Guardarlo en un archivo `.coolify-token` junto al script, o exportarlo como `COOLIFY_TOKEN`.
     Nunca subirlo a git.

## Uso

```bash
./deploy.sh              # extractor, backend y frontend, en ese orden
./deploy.sh backend      # solo una app: backend | frontend | extractor
./deploy.sh all --force  # reconstruye sin usar la caché de build
```

El script espera a que cada deploy termine, comprueba que la app responda y se detiene en el primer error.

## Base de datos

No hace falta correr migraciones a mano: el backend ejecuta `prisma db push` al arrancar y
sincroniza las tablas con `prisma/schema`.

- Cambios que solo agregan (tablas, columnas con valor por defecto, índices) se aplican solos.
- Si un cambio **borraría datos** (quitar o renombrar columnas, cambiar tipos), Prisma lo rechaza,
  el backend no arranca y el script lo informa. En ese caso hay que ajustar el esquema o migrar
  los datos antes de volver a desplegar.

## Despliegue seguro con respaldo (`despliegue/`)

Para desplegar con verificación de datos se usan los scripts de `scripts/despliegue/`. Necesitan
acceso SSH como `root` al VPS (no usan token de Coolify):

```bash
scripts/despliegue/estado.sh                     # qué commit de main falta desplegar
scripts/despliegue/prueba.sh --backend <sha> --frontend <sha> --extractor <sha>
                                                 # compila y muestra el SQL en seco
scripts/despliegue/respaldo.sh antes-deploy-<sha>  # dump + foto de los datos
scripts/despliegue/desplegar.sh extractor backend frontend
scripts/despliegue/validar.sh                    # datos idénticos, logs y URLs
```

El procedimiento completo, con las reglas para no dañar datos, está en el skill
`.claude/skills/desplegar-flotacontrol/SKILL.md` (copiado en `.agents/`, `.cursor/` y `.devin/`
para otros agentes).
