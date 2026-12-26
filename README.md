# DigiFacil Backend

API de DigiFacil construida con Express.

## Requisitos

- Node.js 20 o superior

## Instalacion

```bash
npm install
```

## Variables de entorno

Para local usa `.env.dev` y `.env.prod` (no se suben al repo).  
En Railway configura variables en el dashboard del servicio.

Variables disponibles:

- `APP_ENV`: entorno de ejecucion (`development` o `production`).
- `DATABASE_URL`: cadena de conexion PostgreSQL (si la defines, tiene prioridad).
- `DATABASE_URL_DEV`: cadena de conexion PostgreSQL para desarrollo.
- `DATABASE_URL_PROD`: cadena de conexion PostgreSQL para produccion.
- `PORT`: puerto del servidor.
- `CLIENT_URL`: origen permitido para CORS.
- `CLIENT_URLS`: orígenes adicionales separados por coma para CORS. En producción se permiten por defecto `https://digifacil.online` y `https://www.digifacil.online`.
- `JWT_SECRET`: secreto para firmar tokens.
- `ADMIN_EMAIL`: usuario administrador inicial.
- `ADMIN_PASSWORD`: password del administrador inicial.
- `SUPABASE_URL`: URL del proyecto Supabase usado por el backend.
- `SUPABASE_SERVICE_ROLE_KEY`: clave privada de servidor para almacenar comprobantes.
- `RESEND_API_KEY`: clave de Resend para enviar invitaciones de acceso.
- `EMAIL_FROM`: remitente verificado en Resend (por ejemplo, `DigiFácil <accesos@tudominio.com>`).
- `APP_URL`: URL pública del frontend, usada en el enlace de activación (local: `http://localhost:5173`).

Seleccion de base de datos:

- Si defines `DATABASE_URL`, siempre se usa esa.
- Si no defines `DATABASE_URL`:
  - con `APP_ENV=production` (o `NODE_ENV=production`) usa `DATABASE_URL_PROD`.
  - en cualquier otro caso usa `DATABASE_URL_DEV`.

## Prisma (PostgreSQL / Supabase)

1. Instalar dependencias:

```bash
npm install
```

2. Generar cliente Prisma:

```bash
npm run prisma:generate:dev
```

3. Crear/aplicar migraciones:

```bash
npm run prisma:migrate:dev
```

## Desarrollo

```bash
npm run dev
```

La API queda disponible en `http://localhost:4000`.

## Pagos e inscripciones manuales

El administrador registra pagos por Yape o transferencia desde **Inscripciones / pagos**. Puede asociar la operación a un interesado o registrarla directamente, adjuntar un comprobante PNG/JPG/WebP/PDF de hasta 8 MB y revisar el abono antes de confirmar. El archivo se guarda en el bucket público `digifacil-comprobantes` de Supabase, bajo una ruta por inscripción. PostgreSQL conserva la ruta y metadatos; el panel abre la URL pública del objeto. Cualquier persona que obtenga esa URL puede ver el archivo.

Al confirmar, la plataforma activa la matrícula del grupo. Para una cuenta nueva crea un usuario inactivo y envía por Resend un enlace de un solo uso, vigente por 48 horas, para que el alumno configure su propia contraseña. La API puede guardar la matrícula aunque Resend no esté configurado; el panel muestra el estado y permite reenviar el acceso cuando se configure.

Para correo real configura `RESEND_API_KEY`, `EMAIL_FROM` (dominio/remitente verificado en Resend) y `APP_URL` tanto en `.env.dev` como en las variables del servicio productivo. Los comprobantes usan `SUPABASE_URL` y `SUPABASE_SERVICE_ROLE_KEY`; la clave de servicio debe mantenerse solo en el backend. La migración debe aplicarse primero en desarrollo con `npm run prisma:migrate:dev`.

## Produccion

```bash
npm start
```

## Railway

Variables recomendadas en Railway:

- `APP_ENV=production`
- `DATABASE_URL` (recomendado en produccion, prioridad alta)
- `CLIENT_URL`
- `JWT_SECRET`
- `ADMIN_EMAIL`
- `ADMIN_PASSWORD`

Comandos utiles para produccion:

```bash
npm run prisma:generate:prod
npm run prisma:migrate:prod
npm run prisma:seed:prod
```

Seed de admin en produccion:

- Usa `ADMIN_EMAIL`, `ADMIN_PASSWORD` y opcionalmente `ADMIN_USERNAME`.
- El seed es idempotente: crea o actualiza el usuario admin por email.

Flujo recomendado en Railway:

1. Configura variables en Railway: `APP_ENV=production`, `DATABASE_URL`, `CLIENT_URL`, `JWT_SECRET`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`.
2. Deploy command: usa `npm run start:railway` (ya definido en `railway.json`).
3. Build command: usa `npm run build` (genera cliente Prisma).


### Deploy en Railway (recomendado)

1. Start command: `npm run start:railway`
2. Ejecuta migraciones como tarea separada: `npm run railway:migrate`
3. Para evitar errores con pooler (`prepared statement \"s0\" already exists`), usa `DATABASE_URL` de conexion directa para migraciones o configura `DIRECT_URL` en Railway y Prisma la usara en migraciones.
