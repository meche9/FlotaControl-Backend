---
name: desplegar-flotacontrol
description: >-
  Despliega FlotaControl (backend NestJS, frontend React y extractor FastAPI) en
  producción (Coolify en el VPS de mflotacontrol.duckdns.org) sin dañar los datos:
  revisa los cambios, compila y calcula el SQL en seco, respalda la base, despliega en
  orden y valida que los datos sigan idénticos. Usar siempre que se pida desplegar,
  publicar, subir a producción o "pasar" cambios de FlotaControl, aunque solo se diga
  "despliega", "hay cambios nuevos" o "hay cambios en la base de datos".
---

# Desplegar FlotaControl

Producción corre en un VPS con Coolify. Cada app se construye desde la rama `main` de su repo:

| App | Repo | Qué es |
|---|---|---|
| extractor | `meche9/FlotaControl-Extractor` | FastAPI que lee PDF (`/extract-schedule`, `/extract-proforma`) |
| backend | `meche9/FlotaControl-Backend` | NestJS + Prisma + MySQL. Al arrancar ejecuta `prisma db push` |
| frontend | `meche9/FlotaControl-Frontend` | Vite + React, `tsc -b && vite build` |

- Web: https://mflotacontrol.duckdns.org
- API: https://api.mflotacontrol.duckdns.org/api/v1 (la raíz da 404 y los endpoints sin token dan 401: es normal)
- Panel Coolify: https://panel.mflotacontrol.duckdns.org
- phpMyAdmin: https://pma.mflotacontrol.duckdns.org

Los scripts están en `scripts/despliegue/` del repo del backend. Corren desde cualquier máquina
con Bash y entran al VPS por SSH (`root@13.140.141.56`, o `FLOTA_VPS=usuario@host`).

## Requisitos

- Llave SSH autorizada para `root` en el VPS. Si no la hay, no se puede hacer el procedimiento
  seguro (respaldo, SQL en seco, validación): avisa al usuario. `scripts/deploy.sh` (token de
  Coolify) solo encola deploys y sirve para cambios sin base de datos, con su aprobación.
- Clones de los tres repos (son públicos) para leer los diffs.

## Reglas que no se negocian

1. **Los datos existentes no se tocan.** Nunca ejecutes SQL de escritura, `prisma db push --accept-data-loss`,
   `prisma migrate reset` ni restaures un respaldo sin aprobación explícita del usuario.
2. **Siempre respaldo antes de desplegar.** `desplegar.sh` se niega si no hay un respaldo de las últimas 2 horas.
3. **No imprimas secretos**: ni `DATABASE_URL`, ni `MYSQL_ROOT_PASSWORD`, ni `JWT_SECRET`, ni tokens.
   Los scripts los leen dentro de los contenedores sin mostrarlos.
4. **El código es de su autora (meche9).** Si algo no compila, propone la corrección mínima, pruébala con
   `prueba.sh --parche-...` y **pide aprobación antes de commitear**. El commit va a `main` con el formato
   `fix:"descripción"`, sin coautoría ni atribución de IA.
5. **Orden: extractor → backend → frontend.** El backend valida los DTO con `whitelist` y
   `forbidNonWhitelisted`: si el frontend manda campos nuevos antes de que el backend los conozca,
   las peticiones fallan con 400. `desplegar.sh` respeta ese orden aunque se le pasen las apps desordenadas.
6. Si un paso falla, **para y reporta**. No sigas con la app siguiente.

## Procedimiento

### 1. Ver qué hay pendiente

```bash
scripts/despliegue/estado.sh
```

Muestra el commit de `main` y el que corre en producción. Si todo dice `al dia`, no hay nada que desplegar: dilo y termina.

### 2. Revisar los cambios

Por cada app pendiente, en su clon (`git fetch origin main`):

```bash
git log --oneline <prod>..origin/main
git diff --stat <prod> origin/main
git diff <prod> origin/main -- package.json pnpm-lock.yaml requirements.txt prisma/ .env.example
```

Revisa:
- **backend**: cambios en `prisma/schema` (el paso 3 da el SQL exacto), dependencias nuevas, variables de
  entorno nuevas (`process.env.X`) que no existan en Coolify, módulos nuevos registrados en `app.module.ts`.
- **frontend**: que cada endpoint nuevo que llama exista en algún `@Controller` del backend que se va a desplegar, y que no haya URLs fijas (`localhost`, otra API).
- **extractor**: dependencias nuevas en `requirements.txt` y endpoints que use el backend.

Si el backend necesita una variable de entorno nueva, avisa al usuario: se configura en Coolify antes de desplegar.

### 3. Compilar y calcular el SQL en seco

```bash
scripts/despliegue/prueba.sh --extractor <sha> --backend <sha> --frontend <sha>
```

Compila en contenedores desechables dentro del VPS sin tocar producción y muestra el SQL que
`prisma db push` aplicaría a la base real. Cómo leerlo:

| SQL | Qué hacer |
|---|---|
| Vacío | Sin cambios de esquema. Seguir. |
| `CREATE TABLE`, `ADD COLUMN ... NULL` o con `DEFAULT`, `CREATE INDEX`, `ADD CONSTRAINT` | Solo agrega. Seguir. |
| `ADD COLUMN ... NOT NULL` sin `DEFAULT` en una tabla con filas, `MODIFY` que cambia el tipo de una columna con datos, `CREATE UNIQUE INDEX` sobre columnas con duplicados | Puede fallar o perder datos: **para y consulta** al usuario. |
| `DROP TABLE`, `DROP COLUMN`, renombres | **Para.** Prisma lo rechaza sin `--accept-data-loss`, el backend no arranca. Hay que migrar los datos antes y lo decide el usuario. |

Si una compilación falla, sigue la regla 4. Para probar una corrección sin commitearla:

```bash
git diff > /tmp/correccion.patch
scripts/despliegue/prueba.sh --frontend <sha> --parche-frontend /tmp/correccion.patch
```

Errores típicos del frontend: `TS6133` (import o variable sin usar), `TS2554`/`TS2322` (tipos), restos de texto
pegados al final de una línea (`TS1121` por un `01` suelto). Corrige solo eso; no cambies lógica.

### 4. Respaldar

```bash
scripts/despliegue/respaldo.sh antes-deploy-<sha-backend>
```

Guarda en el VPS, en `/root/backups/`, el dump comprimido y una foto de los datos (filas por tabla y suma de
cada columna DECIMAL). Debe terminar en `RESPALDO OK`; si no, no despliegues.

### 5. Desplegar

```bash
scripts/despliegue/desplegar.sh extractor backend frontend   # solo las apps con cambios
```

Cada deploy tarda de 2 a 6 minutos. El script imprime el commit construido y `Rolling update completed`, y se
detiene si alguno queda `failed`. Si falla, lee el log de ese deploy en el panel de Coolify; producción sigue con
la versión anterior, porque el rolling update no reemplaza el contenedor si el nuevo no arranca.

### 6. Validar

```bash
scripts/despliegue/validar.sh
```

Comprueba contenedores sin reinicios, que `prisma db push` sincronizó y Nest arrancó, que el backend llega al
extractor, URLs públicas, que el bundle apunte solo a la API de producción y que **las filas y sumas existentes
sean idénticas** a la foto del respaldo. Debe terminar en `VALIDACION OK`.

- Las tablas o columnas nuevas aparecen como `+` y son esperables si el esquema las agregó.
- `refresh_tokens` y `password_reset_tokens` cambian con cada inicio de sesión: se muestran aparte y no cuentan.
- Si hay **valores distintos**: el sistema está en uso, así que puede ser gente trabajando (la app o phpMyAdmin)
  durante el deploy. Antes de concluir nada, revisa quién escribió:
  `docker logs --since 30m $(docker ps --filter name=ecdt65f4necxahp9ismmm162 -q)` para phpMyAdmin
  (`/table/replace`, `/sql`) y los logs del backend. Informa al usuario qué cambió y por qué.

### 7. Informar

Reporta en una tabla: app | commit anterior → nuevo | cambios de esquema aplicados | resultado. Incluye
la ruta del respaldo y cualquier corrección que se haya commiteado.

## Emergencias

Volver a la versión anterior de una app: en el panel de Coolify → la app → **Deployments** → redeploy del
deploy anterior. Restaurar la base **solo con aprobación explícita del usuario**, porque borra lo que se haya
escrito después del respaldo:

```bash
ssh root@13.140.141.56 'zcat /root/backups/<respaldo>.sql.gz | docker exec -i g6hsdrgyauc7xtfwk1anlggv sh -c "mysql -uroot -p\"\$MYSQL_ROOT_PASSWORD\""'
```

## Referencia

| Recurso | UUID en Coolify |
|---|---|
| extractor | `4wtvs2d2kbpf25izq5lt2cww` (alias interno `flotacontrol-extractor:8000`) |
| backend | `ytntjoigd0rub19xyilpcltw` |
| frontend | `8yaxezx8gra5eovb1mzrxxdi` |
| MySQL (base `flotacontrol`) | `g6hsdrgyauc7xtfwk1anlggv` |
| phpMyAdmin | `ecdt65f4necxahp9ismmm162` |
| Mailpit | `aszsou5yeax6hwo3yddvl1yp` |

Coolify se maneja por SSH con `docker exec coolify php artisan tinker` (lo hace `remoto/desplegar.sh`). El
firewall solo deja abiertos 22, 80 y 443; no abras puertos.
