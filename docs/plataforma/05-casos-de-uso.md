# Casos de uso reales

Escenarios concretos, ordenados de mayor a menor retorno esperado. Cada uno indica quién lo dispara, qué
agentes intervienen, qué sale y cómo saber si funciona. Los ahorros de tiempo son **estimaciones** a validar
en el piloto, no mediciones.

## Resumen

| # | Caso | Entrada | Agentes | Salida | Retorno esperado | Riesgo |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | Tests para un PR | GitHub | Workflow de tests | Commit con tests + comentario | Alto | Bajo |
| 2 | Revisión previa de un PR | GitHub | Revisión de código | Comentarios en línea | Alto | Bajo |
| 3 | Documentación al fusionar | GitHub | Documentación | PR de documentación | Medio-alto | Bajo |
| 4 | Pregunta rápida desde el editor | VS Code | Revisión, tests, docs | Chat y diff | Medio-alto | Bajo |
| 5 | Diagnóstico de una incidencia | Teams | Logs (+ base de datos) | Resumen y causa probable | Alto | Medio |
| 6 | Pipeline en rojo | Teams o GitHub | Revisar resultados | Explicación y arreglo sugerido | Medio | Bajo |
| 7 | Consulta de datos para soporte | Teams | Base de datos | Resultado y consulta usada | Medio | Alto |
| 8 | Refinar una idea en historias | Teams o GitHub | Product owner | Historias con criterios | Medio | Bajo |
| 9 | Onboarding de un repositorio | VS Code o Teams | Documentación | Mapa del repositorio | Medio | Bajo |
| 10 | Migración o actualización de dependencias | GitHub | Revisión + tests | PR con cambios y tests | Medio | Medio |
| 11 | Triaje de issues | GitHub | Product owner | Etiquetas, duplicados, preguntas | Bajo-medio | Bajo |
| 12 | Diagramas y material visual | Teams, VS Code | Imágenes | Diagrama Mermaid o imagen | Bajo | Bajo |

---

## 1. Tests para un PR

**Situación.** Una desarrolladora abre un PR que añade un cálculo de descuentos en `OrderService`, con
tres métodos nuevos y ningún test.

**Flujo.**

1. Comenta `/ia tests` en el PR.
2. Actions llama al backend; arranca el workflow del diagrama.
3. *Revisar código* identifica los casos: importe cero, descuentos acumulados, redondeo, cliente sin plan.
4. *Generar tests* escribe 8 tests. *Revisar tests* rechaza dos (aserciones triviales) y pide repetirlos.
5. Se ejecutan en Actions: 7 pasan y 1 falla. *Revisar resultados* indica que la falla es un **bug real
   de redondeo** en el código, no del test.
6. El agente **no toca el código**; comenta el hallazgo y deja los 7 tests pasando y el octavo marcado.

**Salida en GitHub.**

> 🧪 Tests generados para este PR: 7 pasan, 1 falla.
> **Posible bug:** `ApplyDiscount` redondea hacia abajo con importes de 3 decimales. Test:
> `test_discount_rounding_three_decimals`. Cobertura de `OrderService`: 41 % → 78 %.
> Commit: `ia/tests-pr-231`.

**Cómo medir.** Porcentaje de tests que sobreviven a la revisión humana, bugs reales encontrados,
cobertura ganada por PR, tiempo ahorrado (estimado: 30-60 minutos por PR con lógica nueva).

**Cuidado.** Tests que prueban lo que el código hace, no lo que debería hacer. Por eso el generador no
debe ver la implementación o debe recibir la especificación (descripción del PR, issue enlazado).

---

## 2. Revisión previa de un PR

**Situación.** El equipo es pequeño y los PR esperan días a un revisor.

**Flujo.** `/ia review` (o automático en rutas críticas). El agente revisa el diff con las guías del
repositorio y publica **una sola revisión** con un máximo de 10 comentarios: bugs, seguridad,
mantenibilidad. Marca severidad. No aprueba ni rechaza el PR.

**Ejemplo de comentario útil.** "Esta consulta concatena `customerId` en el SQL (línea 48). Entrada de
usuario → inyección SQL. Usa un parámetro."

**Ejemplo de comentario que hay que evitar.** "Considera renombrar la variable `x`." (ruido de estilo
que ya cubre un *linter*).

**Cómo medir.** Comentarios resueltos o aceptados frente a descartados (objetivo > 50 %), tiempo hasta la
primera revisión, bugs detectados antes de la revisión humana.

**Cuidado.** Si el ruido supera al valor, el equipo lo ignora para siempre. Empezar con pocos
comentarios y subir.

---

## 3. Documentación al fusionar

**Situación.** El README y el changelog están desactualizados en la mayoría de los repositorios.

**Flujo.** Al fusionar un PR a `main`, el agente lee el diff y los títulos de los PR, actualiza el
changelog y los apartados de README o documentación de API afectados, y abre una **PR de
documentación**. Un humano la revisa en un minuto.

**Variantes.** Generar documentación de una API a partir del esquema OpenAPI, una guía de migración al
detectar un cambio incompatible, diagramas Mermaid de los módulos.

**Cómo medir.** Porcentaje de PR de documentación aceptados con cambios menores; frescura (fecha del
último cambio de documentación frente al último cambio de código).

---

## 4. Pregunta rápida desde el editor

**Situación.** Un desarrollador está en medio de una tarea y quiere tests o una explicación sin salir de
VS Code.

**Flujo.** Selecciona una función, escribe `@plataforma genera tests` en el chat. La extensión envía el
fichero, la selección y la rama. Respuesta en streaming y un **diff** con los tests que puede aceptar,
editar o descartar (la salida "????" del diagrama).

**Variantes.** "Explica este módulo", "¿qué rompe este cambio?", "escribe la descripción del PR", "revisa
mi diff antes de subirlo" (revisión previa al PR; se descubren los problemas antes de que los vea nadie).

**Cómo medir.** Uso semanal por desarrollador, tasa de aceptación de diffs.

---

## 5. Diagnóstico de una incidencia

**Situación.** A las 18:10 soporte avisa: "los pagos fallan desde las 17:00".

**Flujo en Teams.**

> **Ana:** @plataforma ¿por qué falla el checkout desde las 17:00?

1. El agente de logs consulta Log Analytics (solo lectura) entre las 17:00 y las 18:10, con datos
   **enmascarados**.
2. Agrupa los errores: 94 % son `PaymentGatewayTimeout`, empezaron a las 17:03.
3. Cruza con los despliegues recientes de GitHub: hubo uno a las 16:58 que cambió el tiempo de espera
   de 10 a 2 segundos.
4. Responde con la causa probable, el PR sospechoso, algunas líneas de ejemplo y ofrece **abrir un issue**
   con todo ello.

**Cómo medir.** Tiempo hasta identificar la causa (antes: 30-60 minutos), acierto de la causa probable.

**Cuidado.** Es el caso con más riesgo de fuga de datos: los logs contienen datos personales. Ver
[06-seguridad-y-riesgos.md](06-seguridad-y-riesgos.md). El agente da una **hipótesis**, no una certeza; la
respuesta debe decir qué comprobó y qué no.

---

## 6. Pipeline en rojo

**Situación.** El pipeline del PR 5512 falla y el log tiene 4.000 líneas.

**Flujo.** `@plataforma ¿por qué falla el pipeline del PR 5512?` en Teams, o un comentario automático
cuando falla el *workflow*. El agente lee solo las últimas líneas relevantes del job fallido, identifica el
paso, la causa (dependencia, prueba inestable, configuración) y propone el arreglo.

**Cómo medir.** Porcentaje de diagnósticos correctos; reducción del tiempo hasta el primer arreglo.

---

## 7. Consulta de datos para soporte

**Situación.** Soporte necesita saber cuántos pedidos de un cliente quedaron en estado "pendiente" esta
semana, y hoy espera a que un desarrollador escriba la consulta.

**Flujo.** El agente de base de datos, **con permiso de solo lectura y lista blanca de tablas**, traduce la
pregunta a SQL, pasa el validador (solo `SELECT`, `LIMIT`, tiempo máximo), ejecuta en una réplica y
responde con el resultado **y la consulta usada**, para que sea verificable.

**Reglas.**

- Sin acceso a tablas con datos personales sensibles salvo autorización explícita.
- Resultados con un máximo de filas; los datos personales se enmascaran en la respuesta salvo permiso.
- Cada consulta queda auditada con el usuario que la pidió.

**Cómo medir.** Consultas correctas (se comparan con SQL escrito a mano), cero incidentes.

**Cuidado.** Es el caso de mayor riesgo (inyección de instrucciones, fuga de datos, consultas pesadas).
Dejarlo para el final y empezar con una base de pruebas.

---

## 8. Refinar una idea en historias

**Situación.** Producto escribe en un issue: "los clientes quieren exportar facturas".

**Flujo.** El agente *product owner* lee el issue, el backlog y la documentación, y responde con: historias
de usuario ("Como contable quiero exportar facturas en PDF para…"), criterios de aceptación, preguntas
abiertas ("¿Formatos? ¿Facturas antiguas?"), posibles duplicados y una estimación orientativa. Todo como
**comentario**; el responsable de producto decide.

**Cómo medir.** Historias aceptadas sin cambios sustanciales (objetivo > 50 %), tiempo de refinamiento.

**Cuidado.** Calidad subjetiva y riesgo de dar una falsa sensación de precisión en las estimaciones.

---

## 9. Onboarding de un repositorio

**Situación.** Una persona nueva entra en un proyecto de 200.000 líneas.

**Flujo.** `@plataforma explícame este repositorio`. El agente lee la estructura, los puntos de entrada y
los *README*, y genera un mapa (módulos, flujo de una petición, cómo ejecutar los tests, dónde mirar para
cada tipo de cambio), con un diagrama Mermaid. Se puede guardar como documento del repositorio.

**Cómo medir.** Tiempo hasta el primer PR de una persona nueva; encuesta de utilidad.

---

## 10. Actualización de dependencias

**Situación.** Hay 40 dependencias desactualizadas.

**Flujo.** Un disparador semanal (o un PR de Dependabot) lanza el agente: lee las notas de versión, ajusta
el código por cambios incompatibles, **genera tests de regresión** y abre un PR con el resumen de riesgos.
Siempre hay revisión humana.

**Cómo medir.** PR de dependencias fusionados sin incidencias, tiempo de mantenimiento.

**Cuidado.** Es un cambio de código de producción: es el único caso donde el agente **modifica código no
de pruebas**. Hacerlo solo con PR, nunca directo, y con los tests como red de seguridad.

---

## 11. Triaje de issues

**Situación.** Entran 50 issues a la semana, muchos duplicados o incompletos.

**Flujo.** El agente etiqueta, detecta duplicados, pide los datos que faltan ("¿versión? ¿pasos para
reproducir?") y asigna prioridad **sugerida**. No cierra issues.

---

## 12. Diagramas y material visual

**Situación.** Hace falta un diagrama de secuencia para la documentación.

**Flujo.** El agente genera **Mermaid o PlantUML** (texto versionable) y lo renderiza como imagen. Para
ilustraciones decorativas, un modelo de imágenes.

---

## Casos que conviene NO automatizar

| Caso | Por qué no |
| --- | --- |
| Fusionar PR | Es una decisión humana; el agente nunca fusiona |
| Desplegar a producción | Riesgo y responsabilidad |
| Borrar ramas, issues o datos | Irreversible |
| Cambios de infraestructura o de permisos | Alto impacto, difícil de revisar |
| Escribir en producción a través del agente de base de datos | No hay forma segura de hacerlo sin revisión |
| Decisiones de seguridad (aceptar riesgos, ignorar vulnerabilidades) | Responsabilidad humana |
| Evaluar a personas (productividad, rendimiento) con datos del agente | Problemas éticos y legales; el agente no se diseña para esto |

## Priorización sugerida del piloto

| Orden | Caso | Motivo |
| --- | --- | --- |
| 1º | Tests para un PR (1) | Es el diagrama central, medible, con salida clara |
| 2º | Revisión previa de un PR (2) | Comparte entrada y salida con el 1º |
| 3º | Documentación al fusionar (3) | Bajo riesgo, valor visible |
| 4º | Pipeline en rojo (6) y pregunta desde el editor (4) | Primer contacto con Teams y VS Code |
| 5º | Diagnóstico de incidencia (5) | Requiere datos delicados; después de tener enmascarado |
| 6º | Resto | Según demanda |
