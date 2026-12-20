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

Ventana de 05:30 a 21:40 en Chile continental, 970 minutos. Las cifras son aproximaciones sin reconexiones extraordinarias. El sitio puede usarse fuera de esa ventana, lo que aumenta el consumo. Las consultas de reconciliación con y sin WebSocket son escenarios excluyentes.

| Concepto | 6 usuarios | 22 usuarios |
|---|---:|---:|
| Reconciliaciones cada 120 s con WebSocket | 2.910 | 10.670 |
| Reconciliaciones cada 60 s sin WebSocket | 5.820 | 21.340 |
| Aperturas WebSocket, hasta 98 por usuario contando renovación cada 10 min | 588 | 2.156 |
| GET al abrir o renovar el socket, hasta | 588 | 2.156 |
| Pings de aplicación cada 30 s, antes de la relación 20 a 1 | 11.640 | 42.680 |
| GET por 195 cambios GPS si cada uno genera un aviso por oficina y usuario | 1.170 | 4.290 |

El cron de cinco minutos se invoca 288 veces al día. Solo con autorización y activación, la ventana admite 195 consultas por estación, hasta **975 consultas al proveedor** para las cinco estaciones. Esta cuota externa se debe verificar con FlixBus. Un ciclo con cinco oficinas usa hasta cinco solicitudes externas, hasta dos lecturas centrales de control y hasta tres llamadas D1 por oficina, más hasta cinco avisos a Durable Objects. La confirmación inicial utiliza el siguiente ciclo normal. No agrega consultas al proveedor ni se multiplica por usuario. En las cinco bases vacías, una primera lectura coincidente seguida de la segunda agrega cinco marcas pendientes en total.

Con 22 pestañas conectadas, 10.670 + 2.156 + 2.156 + 4.290 + 288 + 2 suman **19.562** solicitudes de referencia, incluyendo cron y limpieza como margen. Añadir los GET iniciales, navegación, login, recursos, actividad, reconexiones, cambios manuales y carga del resto de la cuenta. Por ejemplo, 1.000 guardados separados con 22 usuarios en la misma oficina podrían añadir hasta 24.000 solicitudes en condiciones normales, contando cada POST, actualización propia y hasta 22 GET por aviso. El cálculo no es un techo ante errores.

**D1 puede agotarse antes que Workers.** Si 22.000 recargas completas leen 200 filas cada una, serían 4,4 millones de filas antes de las demás operaciones. Es un ejemplo de sensibilidad, no una medición. El tablero emplea la revisión ligera, omite la lectura del respaldo cuando hay programación oficial y recibe la telemetría en la misma respuesta. Una consulta GPS idéntica actualiza la marca de frescura sin provocar 22 recargas.

## Decisión de activación

1. Revisar la utilización compartida de Workers y Pages, D1, cron y Durable Objects. En particular, confirmar que las cinco D1 son distintas y que no hay otros cron que dejen la cuenta sin capacidad.
2. Medir en el piloto la CPU por ejecución y los errores 1102, 1027 y 429, filas leídas y escritas, almacenamiento, duración y conexiones durante una jornada de prueba representativa. Los tiempos de Miniflare no equivalen a los de Cloudflare.
3. Verificar en una sola oficina autorizada los tamaños reales de respuesta y el tiempo de normalización. El máximo de 10 ms de CPU también afecta a la autenticación. Probar cada ampliación en lectura antes de autorizar escrituras. Si falta margen, mantener deshabilitadas las oficinas restantes y reducir la carga. No activar facturación ni presuponer capacidad para las cinco estaciones.
