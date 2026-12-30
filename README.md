# Control FlixBus 3.0

La página principal se publica desde `main`. Los Workers `flixbus-gps-piloto` y `flixbus-realtime-piloto` se publican desde `v3-multioficina-piloto`. El sufijo forma parte de sus nombres en Cloudflare. San Fernando conserva los usuarios y registros operativos en su base histórica. Las otras cuatro oficinas usan sus propias tablas v3 en las D1 de cada terminal.

## Tablero y chat de oficinas

El tablero muestra todos los destinos. En PC cada columna tiene su propia barra de desplazamiento. «Ir al pendiente» solo mueve la lista correspondiente. En el celular se puede elegir **Lista** (por hora, predeterminada) o **Columnas** (todos los destinos de la oficina en paralelo, con el día completo e «Ir al pendiente» por destino). La elección se recuerda por usuario en el navegador del teléfono. Desde el menú de un viaje se puede preparar un aviso con la hora, el origen, el destino y la máquina. El usuario revisa el mensaje y pulsa **Enviar**.

El chat es compartido por las cinco oficinas con sesión activa. La oficina de envío se valida con los permisos de la cuenta. El chat no importa notas de los turnos. Evitar compartir datos personales de pasajeros. Los mensajes dejan de estar disponibles a las 24 horas. La limpieza física de mensajes vencidos se hace al abrir el chat o enviar un mensaje. Los archivos caducan por TTL.

Pages crea automáticamente las tablas independientes `chat_mensajes` y `chat_cupo` en la D1 central al usar el chat. Los adjuntos se guardan en el KV ya vinculado, bajo el prefijo exclusivo `chat-oficinas:v1:` y una clave aleatoria. Para abrir un adjunto se verifica la sesión y la vigencia en D1. KV puede tardar alrededor de un minuto en propagar un archivo. El canal `chat-oficinas-v1` usa OfficeHub solo para avisos. No difunde contenido por WebSocket ni invalida las revisiones de horarios. Con el tablero visible mantiene una conexión de avisos. Al abrir el chat se leen los mensajes. Se actualizan al recibir un aviso o al renovar la conexión cada 14 minutos. La consulta de respaldo cada dos minutos solo se usa cuando el canal está desconectado y el chat está abierto y visible.

Límites propios del chat para reservar capacidad del plan gratuito compartido

- 1.200 caracteres, un archivo de hasta 15 MB por mensaje y 10 envíos por minuto por cuenta.
- Hasta **1.000 mensajes en las últimas 24 horas** entre las cinco oficinas. Cada mensaje con foto o video cuenta como un envío. El cupo se recupera a medida que caducan los mensajes. Un reintento con la misma clave de un mensaje vigente devuelve su ID original.
- Hasta 160 reservas de adjuntos o 250 MB en total en las últimas 24 horas. El servidor comprueba los límites de mensajes antes de reservar y vuelve a comprobarlos al publicar. Una reserva ya hecha cuenta aunque falle la carga o se ocupe el último cupo mientras se sube el archivo. Se puede seguir enviando texto al agotar el cupo de archivos.
- Cada pestaña tiene un límite diario UTC de 150 intentos de conexión del chat y 400 consultas automáticas de mensajes. Si se agotan las lecturas automáticas, «Actualizar» permite consultar manualmente. Se guardan solo los contadores en sessionStorage. Al cerrar la pestaña o perder el almacenamiento se pueden reiniciar los contadores. Estos límites excluyen acciones manuales y la consulta posterior a un envío.
- Las cuotas de Cloudflare se comparten con otras aplicaciones. Los límites internos no garantizan el consumo total de la cuenta.

## Comprobación de los Workers

En [Branch control](https://developers.cloudflare.com/workers/ci-cd/builds/build-branches/) de cada Worker, la rama operativa es `v3-multioficina-piloto`. Para evitar compilaciones por cambios de la página en `main`, desactivar **Enable Preview Builds** solo en esos dos Workers. Se mantiene el despliegue automático de la rama operativa. La opción `preview_urls` de Wrangler controla las URL de las versiones y no sustituye esa opción del panel.

La configuración raíz corresponde a Pages. Para comprobar los dos Workers sin subir versiones, ejecutar `npm run check:workers`. El diagnóstico de la página en `/api/salud` indica el número de estaciones con horarios recientes y la presencia del enlace de tiempo real. La entrega de mensajes se comprueba por separado con la prueba local de WebSockets.

## Carga continua y ahorro

El Worker con `wrangler.gps-piloto.toml` consulta la jornada de Chile por UUID de estación. Los servicios con hora de salida programada se incluyen aunque no haya coordenadas ni estimaciones en vivo. Se mantiene el último horario válido del día en caso de fallos. Al cambiar la fecha se requiere una nueva programación y la carga inicial puede necesitar dos lecturas coincidentes. No se reutilizan viajes de ayer como si fueran de hoy.

La hora de cálculo de una estimación (`updated_at`) puede ser anterior a la consulta. El tablero conserva la estimación mientras FlixBus la incluya en la última respuesta válida y esa consulta tenga menos de diez minutos. Al faltar una estimación en la siguiente respuesta válida, se deja de mostrar. Las horas informadas por el GPS se distinguen de las marcaciones del personal. El tiempo transcurrido sin marcar se indica por separado.

**Cancelado por FlixBus** aparece cuando la salida de esa estación indica `CANCELLED` en `status.deviation.deviation_class` o en la desviación de la salida de la parada local. Se identifica el viaje por su ID oficial. La ficha queda tachada y se excluye de pendientes, despachos y avisos de paso. En la lista del celular se encuentra en **Ver cancelados**. Las marcaciones siguen guardadas y una salida real previa genera una advertencia. Si una lectura válida vuelve a incluir ese viaje activo se retira el estado de FlixBus y se respeta cualquier cancelación manual. La falta de señal o la desaparición de un viaje nunca se interpretan como una nueva cancelación.

**Jornadas especiales.** Cuando la primera programación del día tiene menos salidas, faltan destinos del respaldo o cambian mucho las primeras o últimas horas, se espera una segunda consulta completa y coincidente en el siguiente ciclo. Se compara la estación, la fecha chilena y la lista de viajes con sus destinos, horarios, paradas y cancelaciones. El respaldo y los registros del personal se conservan. Con una programación del día ya publicada se mantienen los controles de cobertura frente a pérdidas repentinas de servicios. Las respuestas vacías, parciales o de otra estación se descartan.

| Hora de Chile | Intervalo por terminal |
|---|---|
| 00:00 a 00:09 | 5 minutos para confirmar el nuevo día |
| 00:10 a 04:59 | 10 minutos |
| 05:00 a 21:39 | 5 minutos |
| 21:40 a 23:59 | 10 minutos |

Un solo cron cada minuto y como máximo una consulta oficial por ejecución. Un día local de 24 horas suma 245 turnos de consulta por terminal, 1.225 en total, con independencia del número de operadores. Ante 401, 403 o 429 se respeta la pausa compartida del proveedor. El modo opcional de 10 minutos todo el día requiere cambiar a la vez `PILOT_GPS_MINUTOS` a `10` y la expresión a `*/2 * * * *`.

### Estimación para 24 pestañas visibles durante 24 horas

Escenario de referencia con conexión estable. Doce personas registran y otras doce consultan. Las cifras son proyecciones de solicitudes de Workers y Pages Functions calculadas con la configuración del repositorio.

| Concepto | Solicitudes diarias |
|---|---:|
| Tablero y GPS | 31.512 |
| 900 guardados, unos 75 por operador | 10.800 |
| Chat, con 1.000 mensajes de texto y cuatro chats abiertos en promedio | 9.124 |
| **Total estimado** | **51.436** |

- Tablero y GPS suman 17.280 consultas cada dos minutos, 3.456 conexiones cada diez minutos, 3.456 lecturas al conectar, hasta 5.880 actualizaciones por GPS y 1.440 ejecuciones del cron. Es un cálculo conservador que cuenta avisos y consultas por separado aunque coincidan.
- Por guardado se supone una escritura HTTP, una lectura posterior y diez lecturas de tableros notificados en la oficina y en otras estaciones. El número real depende de las paradas y de las pestañas activas en cada oficina.
- Para el chat se estiman 2.472 conexiones (103 por pestaña), 240 aperturas manuales, 412 lecturas al conectar, 4.000 lecturas por avisos, 1.000 envíos y 1.000 lecturas posteriores al envío. La estimación cuenta las consultas por separado. En la práctica, el navegador agrupa en una sola lectura los avisos y la confirmación del emisor que lleguen dentro de 300 ms.
- Con los 24 chats abiertos, 400 lecturas automáticas por pestaña suman hasta 9.600 consultas de ese tipo, incluidas las renovaciones. Con las mismas conexiones, aperturas y envíos se estiman 14.312 solicitudes de chat y **56.624** en total. Si se agotan las actualizaciones automáticas, el chat muestra la opción de actualizar manualmente. Los contadores presuponen pestañas estables sin reiniciar el almacenamiento de sesión. Cada descarga de adjunto añade una solicitud y normalmente una lectura de KV.
- No se incluyen otras aplicaciones, navegación, autenticación, reconexiones imprevistas ni otras consultas manuales. El [límite compartido de Workers Free y Pages Functions](https://developers.cloudflare.com/pages/functions/pricing/) es de 100.000 solicitudes diarias. Los mensajes sobre conexiones abiertas se contabilizan [por separado en Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/). [D1 Free](https://developers.cloudflare.com/d1/platform/pricing/) admite 5 millones de filas leídas y 100.000 escritas al día. [KV Free](https://developers.cloudflare.com/kv/platform/limits/) admite 1 GB y 1.000 escrituras diarias a claves diferentes. Revisar los consumos reales de la cuenta por separado.

Para evitar recorrer toda la tabla del chat en cada envío, el servidor comprueba primero los extremos del índice de mensajes. Cuando la diferencia de IDs permite que haya 1.000 mensajes, verifica el número real de registros vigentes para admitir huecos. La comprobación se hace dentro del INSERT para que dos oficinas que envían a la vez no puedan superar el límite. Ver [índices y filas leídas en D1](https://developers.cloudflare.com/d1/best-practices/use-indexes/).

Cada comprobación de avisos del tablero consulta la revisión y la identidad de las otras cuatro oficinas. Cuando hay cambios se reutilizan en memoria las salidas de cada oficina mientras coincidan fecha y revisión. Si solo cambió otra oficina, la aplicación recibe las novedades sin volver a leer el listado de turnos local. Los reintentos de WebSocket se espacian hasta cinco minutos durante una caída y la consulta HTTP continúa cada minuto mientras la pestaña esté visible.

## Recorridos y avisos

El tablero agrupa por destino final. Las paradas intermedias se muestran en el servicio. El cruce entre oficinas exige coincidencia de fecha chilena, carrera, destino, terminal y orden de paso. En el terminal final se muestran las salidas registradas en otras oficinas en una sección de lectura independiente. El aviso nunca actualiza los campos del operador local. Las filas anteriores fuera de los grupos habituales se conservan en «Otros registros».

En celular o PC, cada horario incluye el botón **Ver viaje**. El detalle se actualiza con el tablero y muestra las marcaciones de las oficinas anteriores y el registro local. Cada parada calcula su diferencia frente a su propia hora de salida programada. Si falta una salida no se infiere su atraso. El buscador también reconoce la máquina registrada en las oficinas anteriores. Solo viajan el nombre de la oficina, el número de máquina, las horas y la diferencia calculada. Las notas y los datos del personal permanecen en la oficina de origen.

Si la ruta incluye el UUID de una oficina que aún no tiene una fila local vinculada, el despacho se muestra en **Buses hacia esta oficina**. Los cambios de número de máquina, llegada y salida, así como las correcciones y anulaciones, avisan por WebSocket a las oficinas siguientes. Abrir una marcación reutiliza la información recibida.

## Documentación histórica de la versión 2

Las instrucciones siguientes solo describen las versiones anteriores. No usar sus horarios, migraciones ni configuración GPS para la versión 3.

## Sincronización y cuotas gratuitas
- Se conserva el intervalo de 12 segundos en cada pestaña visible. Cada GET sin cambios lee únicamente la cuenta y una fila de revisión, además de los costes de índices. El tablero completo se recupera si cambia la revisión, la fecha o tras un guardado propio. No hay caché persistente de datos de buses.
- Aplicar también `migrations/0006_sync_ligera.sql` después de 0005, tanto en prueba como en producción. La migración 0006 es repetible y no elimina registros. Los triggers incrementan la revisión dentro de la misma operación que modifica horarios o turnos.
- El primer GET de cada día ejecuta la limpieza de respaldo. El Cron independiente sigue siendo imprescindible si no hay usuarios conectados. 
- Medir las cuotas de toda la cuenta tras el despliegue; 6 pestañas durante 16 h 10 min a 12 s implican aproximadamente 29.100 GET/día antes de otros accesos.
## Cambios
- Configuración permanente de horarios por destino y grupo (lunes a sábado / domingo). Se migran los 86 horarios existentes a lunes–sábado; **domingo queda sin horarios hasta que el administrador los configure**. Los tipos directo/indirecto (entrada al terminal de Rancagua) y terminal Sur/San Borja son opcionales para Santiago, tanto en el horario como en el registro del día.
- Registro de bus, hora planificada, llegada, salida, cancelación con motivo opcional, observaciones, quitar/restaurar servicio del día, buses extra. Botones Ahora con hora de Chile ajustada con el servidor.
- Actividad únicamente del día vigente (quién, cuándo, cambios); últimas 250 entradas visibles. Los datos operativos no se guardan en almacenamiento local, informes históricos ni archivos de respaldo propios. La cola de cambios es únicamente en memoria y descarta la fecha anterior al cambiar el día.
- El servidor calcula el día de Chile, nunca lo toma del reloj del operador. Los endpoints operativos eliminan registros de fechas anteriores; un Worker programado separado permite limpiar incluso sin usuarios conectados. La ejecución del Cron puede retrasarse: validar el cumplimiento de la política de privacidad con Cloudflare (retención de plataforma, D1 Time Travel, respaldos, logs y archivos PDF exportados quedan fuera del alcance de este código).
- Cambiar contraseña NO revoca la sesión. Eliminar/desactivar sí; reactivar obliga a iniciar sesión nuevamente. Los tokens de la versión anterior se renuevan una sola vez al desplegar.
## Pruebas y despliegue (NO ejecutar contra producción durante las pruebas)
1. Crear una base D1 de prueba y configurar su binding DB en un proyecto de vista previa independiente. Las configuraciones incluidas de origen contienen el identificador de la base existente. **No apuntar vistas previas ni el Worker de prueba a producción**. Usar un SESSION_SECRET de prueba.
2. Instalar dependencias y ejecutar npm run typecheck y npm test (Node 22.13 o superior). Para una base NUEVA: npm run db:migrate:local (o aplicar las migraciones a la base de prueba explícita). Para una base EXISTENTE con 0001–0004 ya aplicadas manualmente, aplicar solamente 0005 (una única vez, verificando columnas antes); no volver a ejecutar 0002/0003. El script db:migrate:v2:existing es remoto y apunta a la base configurada; no usarlo durante pruebas. Si se administra con D1 migrations apply, registrar las migraciones anteriores ya ejecutadas antes de usarlo en producción.
3. Arrancar npm run dev. Crear primer administrador en entorno de prueba, usuario operador, configurar domingo y probar los escenarios de abajo con datos ficticios.
4. Revisar captura de pantalla y usabilidad móvil; solo después de aprobación, coordinar corte de producción fuera del turno, aplicar la migración 0005 una vez y desplegar Pages desde main tras fusionar. El Worker de limpieza se debe desplegar por separado (npm run deploy:limpieza, revisando el binding) y configurar/verificar sus eventos Cron. NO desplegar sin autorización ni prueba de privacidad. El cron está cada minuto, sin endpoint HTTP público.
## Lista de verificación manual
- [ ] Horarios: confirmar los 86 servicios de lunes a sábado; domingos vacíos hasta configurarlos. Crear/editar/eliminar horario, probar dos destinos y validar persistencia tras recarga. Los registros hoy de un horario eliminado permanecen hasta cambio de día.
- [ ] Operador sin acceso al API de gestión; administrador puede desactivar, reactivar y eliminar cuentas; cambio de contraseña no cierra sesión existente.
- [ ] Probar ruta y terminal para Santiago; no aparecen en los otros destinos. Nuevo horario permanente y bus extra.
- [ ] Llegada y salida manual y Ahora; atraso activo >5 min y puntualidad; cancelar con/sin motivo, descancelar, quitar/restaurar.
- [ ] Desconectar red, editar, ver pendiente, reconectar y confirmar; abrir dos dispositivos y editar campos distintos; comprobar que no se pierdan cambios. No cerrar página con cola pendiente.
- [ ] Actividad del día (incluye antes/después, usuario y hora), no ver días anteriores. Cambiar día en un entorno aislado; verificar purga de ambas tablas, rechazo de POST con fecha anterior, Cron sin visitantes y DST Chile.
- [ ] Filtros, teclado, Android/iOS, escritorio y PDF con todas las filas vigentes; confirmar que no se muestran datos obsoletos.
## Privacidad
Los horarios permanentes y las cuentas son configuración, no historial operativo. No introducir nombres de pasajeros ni otros datos personales en observaciones. Confirmar con la empresa si la retención técnica de infraestructura y las exportaciones están permitidas. No se ha desplegado desde esta rama.

## Control 2.1
Aplicar una vez `migrations/0007_horarios_operativos.sql` en D1 para configurar rutas y domingos. Conserva los registros del día y horarios dominicales que ya existan. La programación se copia desde lunes a sábado y tiene IDs propios para que se pueda editar por separado. El tablero toma ruta y terminal del horario permanente, no de los datos antiguos de operación. En extras sin configuración se muestra Directo / Terminal Sur para Santiago. En la vista **Lista** del celular, los destinos se ordenan juntos por hora. Una salida real o cancelación confirmada pasa a «Salidas anteriores», donde se puede completar la máquina o corregir la marcación. La llegada por sí sola mantiene la ficha en «Por salir». En PC se muestra el día por destino desde la primera salida. «Ir al pendiente» lleva a la primera ficha visible sin salida ni cancelación, aunque haya registros anteriores sin máquina. Los retirados se consultan con su filtro.

## Piloto de seguimiento FlixBus (rama gps-piloto-5min)
**Desactivado por defecto. No desplegar ni consultar automáticamente sin permiso para reutilizar la API y una clave autorizada.** No usar la clave del navegador en GitHub. La integración no cambia horarios, turnos, cancelaciones, usuarios, ni limpieza diaria. Compara por destino y hora exactos; las coincidencias duplicadas se omiten. Solo presenta datos recientes, separados del registro real. No crea ni retira horarios automáticamente; los horarios oficiales no coincidentes se cuentan para revisión. El rango de cada consulta es desde 30 min antes hasta 120 min después, no constituye un horario oficial completo.

Configuración futura con autorización: crear un namespace Workers KV dedicado, vincularlo como GPS_CACHE tanto al proyecto Pages como a un Worker independiente, pegar worker/gps.mjs como módulo de ese Worker (no reemplazar el actual Worker de limpieza), configurar GPS_API_KEY como secreto exclusivamente en el Worker, GPS_ENABLED=true en ambos, y cron */5 * * * *. El cron comprueba hora de Chile (05:30 a 21:40). Mantener deshabilitado el dominio público del Worker si es posible; su handler HTTP responde 404. El Worker almacena una sola instantánea sin coordenadas, identificadores ni datos de pasajeros, con TTL 600 s. La página consulta esa instantánea como máximo una vez cada 5 min por dispositivo visible, independiente de la sincronización manual de 12 s. Una respuesta HTTP 401/403/429 pausa consultas externas por una hora. Si falla el GPS, no altera la operativa del tablero. KV tiene consistencia eventual; comprobar latencia, CPU y cuotas en la prueba antes de activar para todos. Desactivar GPS_ENABLED en ambos servicios para revertir.

## Control 2.8: programación oficial automática (desactivada inicialmente)
La consulta GPS sigue cada 5 min. La programación completa se solicita cada 30 min (05:30–21:40 Chile), no se deducen eliminaciones de la consulta parcial. El modo automático requiere verificar que la API autorizada admite el rango diario completo, sin paginación ni truncamiento, y comparar con el tablero oficial (incluido domingo). El control de cobertura por destino rechaza respuestas vacías, duplicadas, terminales desconocidos, caídas de más del 25% o extremos desplazados en más de 90 minutos; no demuestra por sí solo que la respuesta esté completa. Si falla, se conserva la última programación aprobada del día o los horarios permanentes. No se modifican ni eliminan turnos existentes; se vincula por ID de carrera y, inicialmente, por destino/hora inequívocos. Las bajas después de la primera programación validada requieren dos respuestas completas consecutivas; cualquier registro diario existente se mantiene visible. Los IDs de carreras retiradas se reservan hasta fin de día para permitir ediciones pendientes. La programación pública se guarda en un único registro D1 del día; nunca se guarda historial GPS. El registro se elimina al cambiar de fecha mediante el cron adicional y se ignora si la fecha es anterior. El módulo worker/gps.mjs es independiente del Worker de limpieza.

Antes de activar: aplicar migrations/0008_programacion_oficial.sql en D1; crear KV y Worker independiente con bindings DB (flixbus-turnos-db) y GPS_CACHE, configurar el secreto GPS_API_KEY autorizado y cron */5 * * * *. Configurar Pages GPS_CACHE. Activar GPS_ENABLED=true en ambos; solo tras validar cobertura y CPU en modo GPS, activar GPS_AUTO_HORARIOS=true primero en el Worker, verificar la programación generada y luego en Pages. Para volver al respaldo desactivar GPS_AUTO_HORARIOS en ambos y recargar los clientes. La limpieza existente y sincronización de 12 segundos se conservan. El código no publica la clave. No garantiza límites gratuitos sin medición de CPU, cuotas totales y respuesta diaria real.
