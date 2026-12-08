# 5. Cómo se usa

En todos los casos hacen falta la dirección del servidor y el token. Guardarlos como variables de
usuario, nunca en el repositorio:

```powershell
[Environment]::SetEnvironmentVariable("DEVFACTORY_URL", "https://devfactory.lan", "User")
```

```powershell
[Environment]::SetEnvironmentVariable("DEVFACTORY_API_TOKEN", "<token>", "User")
```

Después, reiniciar el IDE para que las vea.

## 5.1 Visual Studio

**Opción 1: herramienta externa** (menú *Tools → External Tools → Add*):

| Campo | Valor |
|---|---|
| Title | `DevFactory: generar desde este fichero` |
| Command | `pwsh.exe` (o `powershell.exe`) |
| Arguments | `-NoProfile -File "$(SolutionDir)clients\devfactory.ps1" -File "$(ItemPath)" -Out "$(SolutionDir)devfactory-out"` |
| Initial directory | `$(SolutionDir)` |
| Use Output window | Marcado |

Escribes la petición en un fichero `.txt`, lo dejas abierto y lanzas la herramienta.

**Opción 2: fichero `.http`** (Visual Studio 2022 17.5 o posterior): abrir
[clients/devfactory.http](../../clients/devfactory.http) y pulsar *Send request*.

No hay extensión de Visual Studio propia; sería un proyecto aparte.

## 5.2 VS Code

Añadir a `.vscode/tasks.json`:

```json
{
  "version": "2.0.0",
  "tasks": [
    {
      "label": "DevFactory: generar desde este fichero",
      "type": "process",
      "command": "pwsh",
      "args": ["-NoProfile", "-File", "${workspaceFolder}/clients/devfactory.ps1",
               "-File", "${file}", "-Out", "${workspaceFolder}/devfactory-out"],
      "problemMatcher": []
    }
  ]
}
```

## 5.3 GitHub Actions

*Actions → DevFactory → Run workflow*, escribir la tarea y los idiomas. El resultado queda como
artefacto descargable. Requiere el runner autoalojado ([3.8](03-instalacion.md#38-runner-de-github-actions-en-otra-máquina-de-la-red)).

## 5.4 Línea de comandos (con Python)

```powershell
devfactory submit "Un gestor de tareas que guarde en un JSON" --languages en,fr --wait
```

```powershell
devfactory submit --file tarea.txt --wait --out resultado
```

```powershell
devfactory status <id>
```

```powershell
devfactory fetch <id> --out resultado
```

## 5.5 Cómo escribir una buena petición

Cuanto más concreta, menos inventa el analista. Incluir qué entra, qué sale, errores esperados y lo
que **no** se quiere:

> Un programa de línea de comandos que lea un CSV con columnas `fecha,importe` y muestre el total por
> mes. Si una fila tiene un importe no numérico, avisar en stderr y seguir. Si el fichero no existe,
> salir con código 2. Sin interfaz gráfica ni base de datos.

Después de cada trabajo, leer primero `task.txt` (en especial *ASSUMPTIONS*): si la tarea está mal
entendida, todo lo demás también.
