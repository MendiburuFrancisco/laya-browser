# Implementación de la paridad MCP entre Blood y Chromium

El [plan de paridad](PLAN-PARIDAD-MCP.md) define el alcance y los escenarios. Este documento fija el orden de ejecución y las condiciones de aprobación. Todos los paquetes comienzan pendientes. La primera entrega es una matriz reproducible de operaciones por motor.

## Responsabilidades obligatorias

- **Dirección técnica** — Astra (`gpt-6.3-astra`) define contratos, divide el trabajo, asigna archivos, resuelve discrepancias y aprueba o devuelve cada paquete. Puede delegar dirección en Opus si está disponible.
- **Ejecución exclusiva** — Luna (`gpt-6-luna`) implementa, escribe y ejecuta pruebas, actualiza documentación del producto y realiza correcciones o reversiones. Haiku puede asumir estas tareas si está disponible.
- Registrar el modelo efectivo en cada encargo. Si falta un modelo habilitado para el rol, bloquear el paquete e informar al coordinador. Dirección revisa en lectura y nunca sustituye a ejecución. Quien implementa no aprueba su entrega.

## Paquetes y dependencias

Cada fila constituye un encargo para Luna con revisión de Astra. Una dependencia exige aprobación registrada. Los archivos indicados son orientativos hasta que dirección confirme la lista exclusiva de escritura.

| Paquete | Requiere | Trabajo y archivos principales | Evidencia mínima para aprobar |
|---|---|---|---|
| 01 · Línea de base | — | Inventariar cambios locales y `tools/list` por configuración. Aislar la limpieza por ejecución en `test/blood.docker.mjs`. Crear `test/parity/` y registrar `npm run test:parity` en `package.json`. | Matriz de los siete escenarios del plan con idénticos datos, página local y resolución. Dos sesiones Blood concurrentes, cierre normal y terminación del proceso sin afectar al otro contenedor. Repetir y registrar intermitencias. |
| 02 · Capacidades | 01 | Ampliar `src/drivers/`, `src/code-mode.mjs` y `bin/laya-browser-mcp.mjs`. Publicar `browser_capabilities` sin romper los consumidores actuales. | Motor, versión, conexión y soporte completo, parcial, ausente o sin verificar por operación. Misma validación y errores estructurados en MCP y Code Mode. Probar un caso incompatible. |
| 03 · Sesiones | 02 | Implementar guardar, cargar y borrar en `src/session.mjs` y MCP. Distinguir estados guardados y sesiones activas al listar. Revisar `src/downloads.mjs`. | Restaurar cookies y almacenamiento local sintéticos tras reiniciar. Verificar borrado, acceso restringido, separación de pestañas, eventos y archivos. Comprobar transferencias remotas sin disco compartido cuando haya endpoint. |
| 04 · Acciones P0 | 03 | Extender `src/browser-api.mjs`, sesión y MCP con historial, recarga, cierre individual, esperas por texto, URL o elemento y evaluación autorizada. | Verificar redirección, carga fallida, selección tras cerrar un popup y esperas exitosas y vencidas. Denegar evaluación sin permiso y conservar las restricciones de `browser_execute`. |
| 05 · Diagnóstico P0 | 04 | Incorporar consola y completar consultas de red existentes en sesión y MCP. | Localizar un error JavaScript y una petición fallida en su pestaña y navegación. Verificar cuerpos, límites y ausencia de filtraciones entre sesiones. |
| 06 · Ampliaciones P1 | 05 | Dividir en encargos sucesivos de intercepción, cookies y almacenamiento, resolución y emulación, PDF y extracción. Reutilizar API y MCP existentes. | Probar alcance y retirada de reglas, aislamiento por origen, ocultación de valores sensibles, dimensiones efectivas, contenido del PDF y datos extraídos frente a valores conocidos. |
| 07 · Integración Blood | 06 | Evaluar operaciones nativas del plan en `src/blood.mjs` y `src/blood-agent.mjs`. Mantener Playwright como vía común. | Demostrar continuidad de pestaña, cookies y estado con marcadores sintéticos para cada operación integrada. Identificar explícitamente las que abren otro navegador. |
| 08 · Diagnóstico P2 | 07 | Separar HAR, métricas y trazas, y auditorías en encargos por capacidad. | Validar archivos, límites y privacidad, documentar metodología y motor. Registrar incompatibilidades reproducibles en el contrato. |
| 09 · Selección y cierre | 08 | Añadir selección automática optativa y recuperación en sesión y MCP. Actualizar `README.md` y `MCP-LAYA.md`. | Chromium sigue predeterminado. Probar selección inicial, fallo inducido, motivo del cambio, motor final y estado conservado. Ante un envío simulado de resultado incierto, demostrar cero reintentos automáticos. |

Tras 01, dirección revisa las estimaciones del plan original y asigna cada diferencia a un paquete. Un fallo medido puede integrar la línea de base. Para aprobar la corrección se exige observar el efecto real en el navegador, incluso si CDP devuelve éxito.

## Delegación y control de cambios

Copiar esta ficha por encargo, incluidos los subpaquetes de 06 y 08.

```text
Paquete y objetivo observable =
Dirección y modelo / ejecución y modelo =
Dependencias aprobadas y referencia de partida =
Archivos exclusivos / cambios locales que preservar =
Contrato, límites y operaciones fuera de alcance =
Escenarios, comandos y criterios de aceptación =
Evidencia entregada y riesgos abiertos =
Decisión de dirección, fecha y motivo =
```

1. Dirección mantiene un registro compartido de paquetes, propietarios y rutas reservadas. Antes de editar, ejecución registra la revisión base, el estado de Git y una copia local de los archivos afectados con cambios previos, incluidos los archivos nuevos sin seguimiento.
2. Solo admitir trabajo paralelo con dependencias aprobadas, rutas disjuntas y recursos de prueba independientes. Serializar cambios en el registro MCP, sesión, contratos y scripts compartidos. Si aparece una edición ajena o se necesita otra ruta, detener esa edición y pedir a dirección una nueva asignación.
3. Ejecución entrega la diferencia limitada al encargo y sus resultados. Dirección registra **aprobado**, **devuelto** o **bloqueado** y libera las rutas tras la entrega o reversión comprobada.

## Evidencia, escalado y reversión

Guardar por ejecución el identificador de revisión, versiones de motores y Playwright, modo de conexión, comandos, códigos de salida y referencias a artefactos sin secretos. Cada fila de la matriz indica operación, prueba, resultado esperado, efecto en cada motor y clasificación **equivalente**, **diferente**, **incompatible** o **sin ejecutar**. Registrar el motivo de toda omisión.

Ante una regresión, contrato ambiguo, bloqueo del entorno o riesgo de pérdida de datos, Luna detiene el paso afectado y entrega reproducción mínima, impacto y alternativas a Astra. Astra decide la corrección o división del paquete y eleva al coordinador los cambios de alcance. No repetir acciones irreversibles de resultado incierto.

Si se requiere revertir, Luna retira únicamente los cambios propios contrastando la copia inicial y la diferencia entregada. Preserva ediciones posteriores y elimina solo recursos identificados de esa ejecución. Ante solapamientos, escala antes de sobrescribir. Repite las pruebas afectadas y adjunta la comparación con la línea de base.

## Cierre

Luna ejecuta `npm test`, `npm run test:e2e`, `npm run test:blood` y `npm run test:parity`, y vuelve a capturar `tools/list`. Astra coteja la matriz final con 01, las capacidades publicadas y la documentación. Exige evidencia para cada criterio obligatorio, sin regresiones abiertas ni recursos residuales. Una prueba obligatoria sin ejecutar bloquea el cierre. Las incompatibilidades aceptadas deben quedar documentadas con su comportamiento explícito y la decisión de dirección.
