# Presupuesto de Cloudflare Free para el piloto

El repositorio permite estimar el consumo. Para confirmarlo hacen falta las métricas de toda la cuenta, la distribución de usuarios y la cantidad real de ediciones. La captura del panel muestra 7 de 10 bases, incluidas las cinco del piloto. El cambio reutiliza estas bases. Una captura puntual no permite estimar el uso máximo del día ni confirmar capacidad para 22 usuarios.

| Recurso | Límite Free documentado | Efecto en el piloto |
|---|---|---|
| [Workers](https://developers.cloudflare.com/workers/platform/limits/) y [Pages Functions](https://developers.cloudflare.com/pages/platform/limits/) | 100.000 solicitudes al día, 10 ms de CPU por petición y por ejecución de cron, 50 subconsultas externas por invocación | Pages comparte cuota con Workers. El middleware también atiende recursos del sitio. La espera de red no consume CPU. |
| Cron | 5 disparadores por cuenta | Dos expresiones en este repositorio, una de GPS y otra de limpieza. Revisar los demás proyectos. |
| [D1](https://developers.cloudflare.com/d1/platform/limits/) | 10 bases por cuenta, 500 MB por base, 5 GB en total, 50 consultas por invocación | Cinco bases del piloto. Una llamada batch cuenta como una consulta para ese tope. |
| [Operaciones D1](https://developers.cloudflare.com/d1/platform/pricing/) | 5.000.000 filas leídas y 100.000 escritas por día | Incluye búsquedas, índices, triggers, actividad y limpieza. |
| [Durable Objects SQLite](https://developers.cloudflare.com/durable-objects/platform/pricing/) | 100.000 solicitudes y 13.000 GB-s diarios | Hibernación y respuesta automática a ping. Las conexiones y los avisos internos cuentan. Los mensajes salientes son gratuitos. Los entrantes tienen relación de facturación 20 a 1. |
| [Pages](https://developers.cloudflare.com/pages/platform/limits/) | 500 compilaciones por mes y una simultánea | Revisar compilaciones automáticas de ramas y Workers antes del push. |

## Escenarios con una pestaña visible por usuario

Día de 24 horas con una pestaña visible por persona. Las consultas de reconciliación con y sin WebSocket son escenarios excluyentes.

| Concepto | 6 usuarios | 22 usuarios |
|---|---:|---:|
| Reconciliaciones cada 120 s con WebSocket | 4.320 | 15.840 |
| Reconciliaciones cada 60 s sin WebSocket | 8.640 | 31.680 |
| Aperturas WebSocket con renovación cada 10 min | 864 | 3.168 |
| GET al abrir o renovar el socket | 864 | 3.168 |
| Pings de aplicación cada 30 s antes de la relación 20 a 1 | 17.280 | 63.360 |
| GET por 245 cambios GPS si cada uno genera un aviso por oficina y usuario | 1.470 | 5.390 |

La captura del piloto de las 14:25 del 20 de diciembre muestra 27 ms de CPU y 822 ms de tiempo total en una ejecución que agrupaba las cinco estaciones. La ejecución terminó correctamente. Cloudflare admite excesos ocasionales, pero el límite documentado en Free es 10 ms de CPU por ejecución y pueden producirse cortes si se supera repetidamente.

Un solo disparador se ejecuta cada minuto. La consulta es cada cinco minutos por oficina de 05:00 a 21:39 y de 00:00 a 00:09, y cada diez minutos el resto del día. Son 1.010 minutos rápidos y 430 minutos de ahorro. La doble confirmación usa la siguiente consulta programada. Los límites del proveedor son independientes. Los errores 401, 403 o 429 pausan las cinco estaciones.

| Frecuencia por terminal | Invocaciones del cron por día UTC | Consultas GPS por jornada chilena de 24 h | GET por avisos GPS con 22 usuarios |
|---|---:|---:|---:|
| 5 y 10 min, predeterminada | 1.440 | 1.225 | 5.390 |
| 10 min, opcional | 720 | 720 | 3.168 |

En el cambio de hora, una jornada local puede durar 23 o 25 horas. Cada refresco GPS con carreras ya identificadas omite los dos listados D1 de turnos y horarios. La incorporación de una carrera nueva vuelve a consultar ambos para proteger las anotaciones. Las respuestas incompletas se rechazan antes de cargar esos listados.

Con 22 pestañas conectadas, 15.840 + 3.168 + 3.168 + 5.390 + 1.440 + 2 suman **29.008** solicitudes de referencia, incluyendo cron y limpieza como margen. Añadir los GET iniciales, navegación, login, recursos, actividad, reconexiones, cambios manuales y carga del resto de la cuenta. Por ejemplo, 1.000 guardados separados con 22 usuarios en la misma oficina podrían añadir hasta 24.000 solicitudes en condiciones normales, contando cada POST, actualización propia y hasta 22 GET por aviso. Con el intervalo opcional, la misma referencia sin guardados sería de 26.066 solicitudes. El cálculo no es un techo ante errores.

**D1 puede agotarse antes que Workers.** Si 22.000 recargas completas leen 200 filas cada una, serían 4,4 millones de filas antes de las demás operaciones. Es un ejemplo de sensibilidad, no una medición. El tablero emplea la revisión ligera, omite la lectura del respaldo cuando hay programación oficial y recibe la telemetría en la misma respuesta. Una consulta GPS idéntica actualiza la marca de frescura sin provocar 22 recargas.

## Decisión de activación

1. La captura de las 14:26 mostraba aproximadamente 56.520 filas leídas y 1.270 escritas en toda la cuenta, en torno al 1,13 % y 1,27 % del límite diario de D1. Era una medición parcial previa a la publicación de horarios. Revisar la utilización compartida de Workers y Pages, D1, cron y Durable Objects. En particular, confirmar que las cinco D1 son distintas y que no hay otros cron que dejen la cuenta sin capacidad.
2. Medir en el piloto la CPU por ejecución y los errores 1102, 1027 y 429, filas leídas y escritas, almacenamiento, duración y conexiones durante una jornada de prueba representativa. Los tiempos de Miniflare no equivalen a los de Cloudflare.
3. Si la proyección hasta el reinicio de D1 de las 00:00 UTC se acerca al límite, comprobar primero si las lecturas vienen de las recargas del tablero, de otros proyectos o del GPS. Reducir el GPS solo reduce su propia carga y los avisos que provoca. Si se excede el límite de filas de D1, la API rechaza consultas hasta el reinicio y los nuevos guardados no están garantizados.
4. Verificar en una sola oficina autorizada los tamaños reales de respuesta y el tiempo de normalización. El máximo de 10 ms de CPU también afecta a la autenticación. Probar cada ampliación en lectura antes de autorizar escrituras. Si falta margen, mantener deshabilitadas las oficinas restantes y reducir la carga. No activar facturación ni presuponer capacidad para las cinco estaciones.
