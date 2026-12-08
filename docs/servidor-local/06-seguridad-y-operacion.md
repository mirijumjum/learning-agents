# 6. Seguridad y operación

## 6.1 El riesgo principal: ejecutar código escrito por un modelo

| `DEVFACTORY_SANDBOX` | Qué hace | Dónde |
|---|---|---|
| `off` (por defecto) | No ejecuta nada | Cualquier sitio |
| `docker` | Contenedor desechable: sin red, solo lectura, sin capacidades, límites de CPU, memoria, procesos y tiempo | Servidor |
| `local` | Ejecuta en la propia máquina, sin protección real | Solo tu PC, para experimentar |

El servidor **se niega a arrancar** en la red con `sandbox=local` o sin un token de al menos 24
caracteres.

Pertenecer al grupo `docker` equivale a ser root en esa máquina. Si es un servidor compartido, usar
**Docker rootless** para el usuario `devfactory`, o dedicar una VM, o dejar `sandbox=off` y ejecutar
los tests en CI.

## 6.2 Otros riesgos

| Riesgo | Protección | Queda por hacer |
|---|---|---|
| Alguien de la red usa la API | Token, HTTPS, cortafuegos | Un token por usuario: hoy es compartido y no se sabe quién pidió qué |
| Ollama no tiene autenticación | Escucha solo en `127.0.0.1` | Nada |
| Instrucciones maliciosas en el prompt | Los agentes no tienen herramientas ni acceso al sistema; solo devuelven texto que el código valida | Revisar el código generado antes de usarlo |
| Runner autoalojado ejecuta código del repositorio | Máquina aparte, solo `workflow_dispatch`, permisos de solo lectura | **No usarlo en repositorios públicos**: este repositorio es público, así que el workflow se entrega como plantilla y no está activado |
| Datos que salen de la empresa (versión B) | Avisar a los usuarios | Autorización de seguridad antes de usar código interno; hoy **no hay enmascarado** de secretos |
| Gasto descontrolado | Tope por trabajo, cola de 20, un trabajo a la vez | Límite mensual en la consola del proveedor |
| Código con licencia o calidad dudosa | Revisión humana obligatoria | Política del equipo |

## 6.3 Parada de emergencia

Poner `DEVFACTORY_ENABLED=false` y `sudo systemctl restart devfactory` (no admite trabajos nuevos;
los que estaban en cola sí se ejecutan), o `sudo systemctl stop devfactory` para parar todo.

## 6.4 Mantenimiento

| Cuándo | Qué |
|---|---|
| A diario (automático) | Copia de `/var/lib/devfactory` al disco de copias |
| Semanal | Revisar `journalctl -u devfactory` y el espacio (`df -h`) |
| Mensual | Actualizaciones del sistema, reconstruir la imagen del sandbox, probar una restauración |
| Cada 6 meses | Cambiar el token y las claves de API |

Los trabajos no se borran solos. Para eliminar los de más de 60 días (borrado definitivo):

```bash
sudo find /var/lib/devfactory/jobs -mindepth 1 -maxdepth 1 -mtime +60 -exec rm -rf {} +
```

## 6.5 Problemas habituales

| Síntoma | Causa probable | Solución |
|---|---|---|
| El servicio no arranca: `API_TOKEN ... is required` | Escucha en la red sin token | Poner token, o `DEVFACTORY_HOST=127.0.0.1` |
| `401` | Token distinto en cliente y servidor | Revisar variables y reiniciar el IDE |
| Aviso de certificado | CA de Caddy no instalada en ese equipo | Instalar el certificado raíz |
| Resultados incoherentes o que "olvidan" cosas | Contexto de Ollama pequeño | `OLLAMA_CONTEXT_LENGTH`, comprobar con `ollama ps` |
| Muy lento | El modelo no cabe en la GPU | `ollama ps` debe decir `100% GPU`; usar un modelo menor |
| `No complete '=== FILE:' block found` | Modelo demasiado débil o respuesta cortada | Modelo mejor o subir `DEVFACTORY_MAX_OUTPUT_TOKENS` |
| `The sandbox could not start` | Falta la imagen o permisos de Docker | Apartado [3.5](03-instalacion.md#35-sandbox-de-tests) |
| `Token budget exhausted` | Tarea demasiado grande | Dividirla o subir el tope |
| El workflow queda en *Queued* | Runner apagado o sin la etiqueta `devfactory` | Revisar *Settings → Actions → Runners* |

## 6.6 Cómo saber si merece la pena

Preparar 10 tareas reales y, para cada modelo candidato, anotar: ¿la tarea se entendió bien?,
¿pasan los tests?, ¿los tests comprueban algo útil?, ¿cuánto hubo que corregir a mano?, tiempo y
coste. Decidir el modelo y la compra de hardware con esa tabla.
