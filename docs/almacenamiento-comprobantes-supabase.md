# Almacenamiento de comprobantes de pago

**Fecha:** 26 de diciembre de 2026  
**Hora:** 02:31 PET (America/Lima)

## Configuración

- Bucket usado: `digifacil-comprobantes`.
- Se verificó que el bucket existe y está marcado como público en los proyectos Supabase de desarrollo y producción.
- El backend usa `SUPABASE_URL` y `SUPABASE_SERVICE_ROLE_KEY` del entorno activo. Las credenciales permanecen en el servidor.
- El bucket acepta PNG, JPEG, WebP y PDF con un máximo de 8 MB.

## Ruta y lectura

Cada comprobante se sube a una ruta única por inscripción:

```text
enrollment-<id-de-inscripción>/<uuid>-<nombre-sanitizado>
```

PostgreSQL guarda la ruta, el nombre del archivo, el tipo MIME y la fecha de subida. El contenido del archivo permanece en Supabase Storage. El endpoint administrativo devuelve la URL pública del objeto para que el panel lo abra.

Los objetos de un bucket público se pueden leer mediante su URL sin iniciar sesión. El endpoint de carga y la entrega de credenciales a Storage siguen estando detrás del backend administrativo.

## Corrección del error de bucket inexistente

Cuando el bucket todavía no existe, Supabase Storage puede devolver HTTP 400 con el cuerpo `code: NoSuchBucket` y `statusCode: 404`; también puede responder HTTP 404. El backend ahora reconoce ambas respuestas y puede crear el bucket público si falta. Si existe como privado, la carga falla con un mensaje explícito de configuración.

El error anterior ocurrió antes de guardar el archivo: Supabase respondió `NoSuchBucket`, el backend solo esperaba HTTP 404 y devolvió HTTP 500. La inscripción ya se había guardado, pero no tenía una ruta de comprobante asociada. Se puede adjuntar desde su tarjeta en el panel sin crear otra inscripción.

## Cambios de código

- `src/routes/enrollmentRoutes.js` usa el bucket público, configura su creación como pública cuando no existe y devuelve URLs públicas de lectura.
- `README.md` documenta el bucket y las variables del backend.
- El cambio no requiere migración de PostgreSQL.

## Verificación

- El bucket respondió correctamente en los entornos dev y PRD, con `public: true`.
- El backend generó Prisma Client y el frontend compiló correctamente.
- La existencia y configuración del bucket se verificaron; no se subió un comprobante real como parte de esta verificación.
