# Control FlixBus 3.0 · piloto de cinco oficinas

Solo para `v3-multioficina-piloto` y `control-flixbus-piloto`. El responsable confirmó la autorización para consultar el GPS oficial. En la captura del Worker se ve la lectura habilitada y la publicación desactivada. **Falta comprobar la respuesta real de cada terminal, la preparación de D1 y el consumo compartido.** Las pruebas locales emplean muestras del repositorio.

## Antes de publicar la rama

Un push puede activar Pages y Workers Builds. Verificar primero las ramas y los proyectos conectados en Cloudflare. Excluir producción y sus vistas previas. No ejecutar migraciones antiguas sobre bases existentes. Dejar que se vacíen las colas de guardado antes de actualizar. Las cookies anteriores se invalidarán una vez al cambiar de versión.

1. Confirmar en Cloudflare los cinco UUID de D1 contra `wrangler.gps-piloto.toml`. Verificar el mismo mapeo en Pages y limpieza. En cada D1 ya inicializada ejecutar **solo** el archivo de identidad que le corresponde. Los archivos crean metadatos sin borrar registros ni reemplazar la identidad de una base etiquetada. Si la identidad devuelta no coincide, detener la preparación y comprobar las vinculaciones. Una identidad ausente o equivocada produce HTTP 503. Un error en la base central bloquea el acceso a todas las oficinas.
2. Revisar en cada base que existen `horarios`, `turnos`, `actividad_dia`, `programacion_oficial`, `sync_estado` con id 1 y sus triggers. La D1 central necesita además `usuarios.oficina`, `usuarios.sesion_version` y `sesiones_revocadas`. Confirmar el resultado de la consulta de respaldo indicada más abajo.
3. Revisar los secretos exclusivos del piloto. Pages necesita `SESSION_SECRET`. `SETUP_TOKEN` solo se usa para crear el primer administrador con la base vacía. Eliminarlo tras el alta. Las claves del GPS nunca van en Pages ni en Git. En el Worker GPS, `keep_vars` conserva el valor de `PILOT_GPS_ENABLED` del panel. Si falta o es distinto de `true`, no se consulta. El archivo de despliegue define las cinco oficinas para lectura, restablece `PILOT_AUTO_HORARIOS=false` y vacía `PILOT_AUTO_OFICINAS`. Para acotar las consultas, ajustar `PILOT_GPS_OFICINAS` antes de desplegar. Tras cada despliegue revisar el estado de estas variables.
4. Tras las verificaciones y con el piloto autorizado, actualizar la clase SQLite `OfficeHub` en `flixbus-realtime-piloto`, el sitio Pages (salida `public`) y `flixbus-gps-piloto` en modo de diagnóstico. El binding `REALTIME` apunta a esa clase tanto en Pages como en GPS. Revisar `flixbus-limpieza-piloto` por separado antes de habilitarlo. Su cron `0 3,4 * * *` en UTC purga días anteriores según la fecha de Chile, igual que el primer GET del día. Los Workers no requieren URL pública.
5. Iniciar sesión con cuentas de prueba. Verificar dos navegadores, cambio de oficina, reconexión, historial y retención antes de cualquier uso operativo. Si hay incidencias, detener primero las consultas y las escrituras GPS. Volver a las versiones anteriores **del piloto** en Pages y Workers si hace falta. Dejar intactas las bases y las tablas de identidad. La versión anterior carece de la nueva revocación, por lo que conviene rotar el secreto exclusivo del piloto al revertir para evitar que se acepten cookies antiguas.

| Oficina | D1 | Binding | SQL de identidad |
|---|---|---|---|
| San Fernando | flixbus-piloto-sf | PILOT_DB | [sanfernando.sql](identidad/sanfernando.sql) |
| Santiago Terminal Sur | flixbus-piloto-stgo | PILOT_SANTIAGO | [santiago.sql](identidad/santiago.sql) |
| Curicó | flixbus-piloto-curico | PILOT_CURICO | [curico.sql](identidad/curico.sql) |
| Rancagua | flixbus-piloto-rgua | PILOT_RANCAGUA | [rancagua.sql](identidad/rancagua.sql) |
| Santa Cruz | flixbus-piloto-scrz | PILOT_SANTACRUZ | [santacruz.sql](identidad/santacruz.sql) |

Solo en una D1 piloto **nueva y vacía**, antes de la identidad, inicializar San Fernando con `sanfernando-consola.sql` o las otras con `nueva-oficina-consola.sql`. Estos scripts iniciales no son actualizaciones. La semilla de San Fernando tiene 86 salidas de lunes a sábado y 74 el domingo. Las demás semillas están vacías. Comprobar el estado real en cada base.

```sql
SELECT oficina, estacion FROM piloto WHERE id=1;
SELECT grupo, destino, COUNT(*) AS cantidad, MIN(hora_plan), MAX(hora_plan)
FROM horarios GROUP BY grupo, destino ORDER BY grupo, destino;
SELECT name FROM sqlite_schema WHERE type='trigger' ORDER BY name;
```

## Preparar las cuatro oficinas nuevas

1. Verificar la identidad D1 y el enlace a la estación para cada oficina. Desde **Mi cuenta**, asignar cada operador a su oficina y comprobar el acceso con esa cuenta.
2. Validar la lectura de cada terminal y habilitar la publicación únicamente en las oficinas contrastadas, siguiendo la sección de verificación. Una oficina con el grupo de horarios vacío puede iniciar el día sin ingresar ninguna hora a mano, incluso en domingo.
3. En ese caso, el Worker espera dos lecturas completas coincidentes separadas entre 4 y 7 minutos. La primera guarda en D1 solo una huella de la programación y la hora de consulta. La segunda comprueba la estación, fecha chilena, identificadores de carrera, destinos, horas, tipos y terminales. Las estimaciones pueden cambiar entre ambas. Si cambian los horarios o expira la ventana, se vuelve a esperar confirmación. El tablero muestra el estado de espera.
4. **Horarios de respaldo** es opcional. Se puede importar una lista ya verificada si se necesita operar durante una caída anterior a la primera lectura válida del día. No copiar horarios entre estaciones ni reutilizar como actuales los de ayer.

## Cron y diagnóstico de Curicó

El nuevo disparador es `* * * * *`. El Worker procesa como máximo una oficina por minuto según la hora programada. En un ciclo que comienza a las 05:30 de Chile corresponden San Fernando a las 05:30, Santiago Terminal Sur a las 05:31, Curicó a las 05:32, Rancagua a las 05:33 y Santa Cruz a las 05:34. El patrón se repite cada cinco minutos hasta las 21:40 inclusive. Una oficina deshabilitada deja su minuto libre. No cambiar solo el cron del código anterior porque multiplicaría las consultas. Desplegar juntos el nuevo código y su configuración. Al revertir, restaurar primero el cron anterior y verificar su propagación antes de restaurar el código anterior.

En los registros buscar `GPS piloto` durante al menos dos ciclos. Verificar `reconocidas`, `omitidas`, `respaldo`, `gruposSimultaneos`, cantidades por destino y extremos de jornada. Un rechazo de cobertura ahora distingue ausencia de salidas, destino ausente, caída total o por destino, extremos de jornada e identidad ambigua. La captura de la versión anterior por sí sola no distingue estas causas.

Dos salidas al mismo destino y hora pueden coexistir si sus identificadores son distintos y se confirma la coincidencia en dos ciclos. Cada una tiene su propio índice y estimaciones. El tablero indica el orden dentro del grupo de simultáneas. Si había un registro ambiguo en el respaldo, queda separado para revisión. Nunca asignarlo por el orden de respuesta ni importar duplicados al respaldo sin identificadores.

## Horarios y operación diaria

El tablero muestra la última programación válida de la estación del día chileno. Si aún no existe o el documento es inválido, usa los horarios permanentes de esa oficina para el grupo del día. Si tampoco hay respaldo, indica que falta y permite trabajar con extras. Una caída de D1 deja visibles los datos ya cargados en una pestaña abierta. La cola sin confirmar vive en memoria y reintenta al reconectar. Cerrar o recargar la pestaña, perder la sesión o cambiar de día puede descartar pendientes. Revisar el indicador de guardado.

Cada registro diario conserva su clave por fecha, destino e índice. Para vincular una carrera a un registro previo del respaldo se exige una coincidencia inequívoca de destino y hora. Una carrera nueva recibe un índice libre. Si el primer horario ya cambió sin un identificador previo común, el registro queda aparte para revisión. Después se usa el ID de carrera para conservar el índice aunque cambie la hora. Una baja requiere dos lecturas válidas separadas entre 4 y 7 minutos. La reserva sigue vigente el resto del día. Los registros con anotaciones se mantienen visibles como registros del día aunque desaparezca la salida. Los extras manuales no se absorben por coincidencia de hora.

El GPS nunca cambia máquinas, horas reales, cancelaciones, notas ni auditoría. El historial conserva la hora registrada inicialmente. Si dos dispositivos editan campos distintos se combinan los cambios. Si modifican el mismo campo, revisar la actividad y el aviso antes de reintentar. La opción de descartar afecta a toda la cola.

La hora programada procede de `departure.scheduled`. Una estimación es informativa y se oculta si pasan diez minutos sin una lectura válida. Cada oficina recibe solo avisos de cambio. El navegador recupera el estado por API autenticada. Al cambiar la contraseña se renueva la sesión actual y se invalidan las anteriores. El cierre normal revoca solo esa sesión. Al reasignar, desactivar, eliminar o restablecer credenciales se revocan las sesiones correspondientes.

## Verificación antes de publicar horarios

- Comprobar el alcance por estación, el método de autenticación y las cuotas del proveedor bajo la autorización comunicada. Validar la ruta, el formato de las fechas, las zonas horarias, la paginación, la vigencia de estimaciones y que un ID identifica la misma carrera durante toda la jornada. El Worker anterior recibió salidas en las cinco estaciones en la ejecución observada del 20 de diciembre. Cuatro pasaron su validación local. Curicó reconoció 55 salidas y rechazó la cobertura. Verificar el motivo con el nuevo diagnóstico y comprobar las condiciones de uso de la ruta y de la clave. Los enlaces públicos y sus UUID no demuestran permiso. Evitar registrar URL de consulta, claves o cargas del proveedor.
- Comparar una exportación autorizada con el tablero oficial completo por estación, incluyendo domingo, cambios de hora, extremos de jornada y servicios simultáneos. La lógica actual clasifica por ciudad final y terminal, sin deducir destinos intermedios. Verificar especialmente Rancagua y los códigos de Santiago. Santiago como origen exige el UUID de Terminal Sur. Confirmar los cinco UUID de `shared/programa.mjs`.
- Solo si se desea un respaldo permanente independiente del GPS para un grupo **vacío**, usar el conversor local sobre un JSON diario autorizado y ya revisado. Desde la raíz ejecutar `node pilot/respaldo.mjs OFICINA AAAA-MM-DD ARCHIVO.json > respaldo.sql` con los valores correspondientes y salida fuera del árbol público. Revisar el SQL y su cantidad antes de aplicarlo a la D1 piloto correcta. Repetir con un día representativo de cada grupo. La herramienta no consulta la red ni ejecuta el SQL. No guardar exportaciones en Git.
- En **Observability → Logs** buscar `GPS piloto`. Revisar la lectura de cada oficina con el secreto exclusivo `GPS_API_KEY`, `PILOT_GPS_ENABLED=true` y su identificador en `PILOT_GPS_OFICINAS`. Mantener `PILOT_AUTO_HORARIOS=false` y `PILOT_AUTO_OFICINAS` vacía. El nuevo diagnóstico registra cantidades, omisiones y, cuando supera las validaciones, el primer y último horario del día. No publica horarios. Los rechazos pueden guardar una pausa. Verificar dos lecturas consecutivas y un cambio de jornada, comparar servicios y medir CPU, errores, lecturas y escrituras antes de ampliar.
- La publicación futura exige además `PILOT_AUTO_HORARIOS=true` y la oficina contrastada en `PILOT_AUTO_OFICINAS`. Ambas listas usan los nombres de los archivos de identidad sin extensión, separados por coma. Las oficinas deben figurar en las dos listas. Para la primera carga sin respaldo o con menos salidas por destino se exige doble confirmación. Cuando existe un respaldo se comprueba la cobertura inicial con él. Tras la primera publicación se compara con la programación oficial del día. Se rechazan omisiones, señales de paginación, identificadores repetidos, pérdida de un destino, caídas grandes y extremos desplazados más de 90 minutos. Estos controles no prueban que el proveedor entregue un día completo. Un destino fuera del catálogo puede bloquear toda la actualización de esa oficina hasta su revisión.
- Para detener la publicación poner `PILOT_AUTO_HORARIOS=false`. Para detener las consultas usar `PILOT_GPS_ENABLED=false`. Las lecturas fallidas conservan la programación válida del día. Un 401 o 403 pausa al menos seis horas y un 429 al menos una hora, respetando esperas mayores de Retry-After. Al actualizar se respeta también cualquier pausa vigente de la versión anterior. Revisar acceso antes de reanudar.

## Plan gratuito y pruebas

Ver [cuotas y escenarios](CUOTAS.md). Las cuotas reales son compartidas con los demás proyectos de la cuenta. No se ha solicitado ningún cambio de plan.

En Node 24 ejecutar `npm ci`, `npm run typecheck`, `npm test` y `npm audit`. La suite compila Pages y usa Miniflare con cinco D1 locales, Durable Objects y red del proveedor sustituida por muestras de prueba. Para incluir Chromium ejecutar `CHROMIUM_PATH=/usr/bin/chromium PILOT_BROWSER=1 npm test` con la ruta al navegador local. Con Chromium instalado por Playwright se puede omitir `CHROMIUM_PATH`. La prueba de navegador sola se ejecuta con `npm run test:browser`.

La simulación de compilación de cada Worker usa `npx --no-install wrangler deploy --dry-run --config wrangler.NOMBRE.toml` con `gps-piloto`, `realtime` o `limpieza`. No verifica el panel remoto ni publica.
