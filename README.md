# Training

A local TypeScript training diary with SQLite storage and an MCP server over stdio. Use Node.js 24 or newer and pnpm 12 for local project commands. Docker runs the server directly with Node. The server uses Node's built-in SQLite and native TypeScript support, and has no external dependencies.

## Start and connect

Run `pnpm start` from this folder to start the server. It reads MCP messages on stdin. A local MCP client should launch it directly. For clients that accept an `mcpServers` configuration, use:

```json
{
  "mcpServers": {
    "training": {
      "command": "node",
      "args": ["/absolute/path/to/training/src/index.ts"]
    }
  }
}
```

Use an absolute path to the Node executable if the client cannot find it. On Windows use forward slashes or escaped backslashes in JSON paths.

The local stdio connection is exercised by `pnpm test`. ChatGPT connectivity on Windows and mobile has yet to be verified.

## Diary and plan

The database is created in `data/training.db`, relative to this project. Set the optional `TRAINING_DB` environment variable to use another database file.

Use `get_training` to read the plan, workouts, exercise performance, and measurements. Use the same exercise name across days so its history follows it. Create workouts and measurements with a caller-generated unique ID. Reuse that ID with the same payload when retrying a create. To correct an entry, first read it, then supply the full updated record with the original ID. Exercise plan moves use a zero-based position within the destination day.

## SQLite schema

The current application creates the following SQLite `STRICT` tables. A question mark marks a nullable column.

| Table | Columns | Keys and ordering |
| --- | --- | --- |
| `workouts` | `id TEXT`, `date TEXT`, `day TEXT`, `minutes REAL?`, `distanceKm REAL?`, `note TEXT?` | Primary key `id`. Export follows insertion order. |
| `exercises` | `workout_id TEXT`, `position INTEGER`, `exercise TEXT`, `kg REAL?`, `note TEXT?`, `has_prescription INTEGER`, `prescribed_sets INTEGER?`, `prescribed_min INTEGER?`, `prescribed_max INTEGER?` | Primary key `(workout_id, position)`. References `workouts(id)`. Position orders the exercises within each workout. |
| `performed_sets` | `workout_id TEXT`, `exercise_position INTEGER`, `position INTEGER`, `kg REAL?`, `reps INTEGER?` | Primary key `(workout_id, exercise_position, position)`. References `exercises(workout_id, position)`. Position orders the sets within each exercise. |
| `plan` | `id TEXT`, `position INTEGER`, `day TEXT`, `exercise TEXT`, `sets INTEGER`, `min INTEGER`, `max INTEGER` | Primary key `id`. Unique `position` orders the current assignments. |
| `metrics` | `id TEXT`, `date TEXT?`, `location TEXT?`, `note TEXT?` | Primary key `id`. Export follows insertion order. |
| `metric_values` | `metric_id TEXT`, `name TEXT`, `value REAL` | Primary key `(metric_id, name)`. References `metrics(id)`. |
| `context` | `id INTEGER`, `content TEXT` | Singleton with primary key `id = 1`. |
| `initialization` | `id INTEGER` | Singleton with primary key `id = 1`. Records that startup seed handling completed. |

Foreign keys enforce cascading deletes for exercises, performed sets, and measurement values. Each exercise entry stores its documented load and historical prescription separately from the loads and reps in its performed sets. `has_prescription` is constrained to 0 or 1 and distinguishes an absent prescription from one whose fields are all unknown. Current plan assignments have their own ordering and can change independently of workout history.

Version 3 JSON preserves public IDs, nests exercises and sets under workouts, and stores each measurement's named values as an object. SQLite row IDs, foreign keys, positions, and the initialization marker stay internal. Array order carries the sequence, and optional values use explicit `null`.

## Training context

Use `get_context` to read the current context as a plain text string. Use `set_context` with `{ "context": "..." }` to replace it; an empty string clears it. This is background and goal information supplied to the assistant, stored separately from workouts and measurements.

For initial import, put a private `context.md` at `./init/context.md` beside `compose.yaml` before starting the server. Docker Compose mounts that file at `/app/init/context.md`. On startup, the server reads it only if the database has no stored context, including when an existing diary database lacks context. After import, `get_context` reads from SQLite and `set_context` writes to SQLite; changing the file later does not overwrite MCP edits, even if the stored string was cleared. The `init/` directory is ignored by Git and mounted read-only. Context is included in version 3 JSON backups.

## Back up or move to another computer

```sh
pnpm run export
pnpm run restore path/to/training-export.json
```

The CLI and MCP tools use version 3 JSON. Export writes to `data/backups/` by default. Use `pnpm run export path/to/new-backup.json` to choose a destination. Restore requires an empty database. Set `TRAINING_DB` to the path of a fresh database to rehearse a restore locally without switching the diary.

For an upgrade from version 1 or 2, pause writes and export with the old server. Keep that export and its database private for recovery. Convert the export with Python 3 and write the result to a separate file:

```sh
python3 migrate-training-backup.py old-export.json training-export-v3.json
TRAINING_DB=/private/path/new-training.db pnpm run restore training-export-v3.json
TRAINING_DB=/private/path/new-training.db pnpm run export /private/path/verification.json
```

Compare the verification export with the converted JSON before switching to the new database. Transfer the version 3 export to the other server.

You can also stop every running diary process and copy the entire `data/` directory to the other installation. Keep private source files and backups in the ignored locations defined by `.gitignore`.

## Tests

Run `pnpm test` to verify MCP calls, plan and history separation, retry behavior, and backup integrity.

## Docker Compose on Linux

The database and backups live in `data/` beside `compose.yaml`, mounted into the container as `/app/data`. Create that directory and grant UID 1000 write access before starting Compose. For a migration, copy an app-generated JSON backup to `init/seed.json` before the first run. The container runs as UID 1000 and needs read access to the seed file. The seed directory is mounted read-only and excluded from the image and Git.

```sh
mkdir -p data
sudo chown 1000:1000 data
docker compose build training
```

After placing any seed file, start or inspect the diary with `docker compose run --rm -T --no-deps training src/cli.ts export -`. The first command that opens the database initializes `data/training.db`. If a seed exists, the database imports it once, in a transaction. With no seed, initialization creates an empty diary. If initialization fails, correct the seed and retry. Subsequent runs reuse the database and ignore the seed. `docker compose down -v` does not delete the bind-mounted `data/` directory.

If an earlier deployment used the named `training-data` volume, its existing database stays in that volume when you switch to this Compose file. Export with the old configuration before switching, convert the backup to version 3 if necessary, and place the version 3 file at `init/seed.json`. Then start the new configuration with an empty `data/` directory. Do not remove the old volume until the restored diary has been checked.

### Connect Codex CLI or ChatGPT Desktop

The client starts an attached container for each MCP session. With the image built or loaded on the Docker host, configure the local client in `~/.codex/config.toml`:

```toml
[mcp_servers.training]
command = "docker"
args = ["compose", "-f", "/absolute/path/to/training/compose.yaml", "run", "--rm", "-T", "--no-deps", "training"]
```

A client on another machine can launch the attached container over SSH. The SSH account needs noninteractive Docker access. Replace the example host and path with your deployment values.

```toml
[mcp_servers.training]
command = "ssh"
args = ["-T", "-o", "BatchMode=yes", "docker-host", "cd /path/to/training && docker compose run --rm -T --no-deps training"]
```

For ChatGPT Desktop, use the same command and arguments in **Settings → MCP servers → Add server → STDIO**. Restart the client and check `/mcp`. ChatGPT web requires an MCP endpoint it can reach over the network.

On normal disconnect, the client closes stdin. The server closes SQLite and exits, then Docker removes the container because it was started with `--rm`. To verify this over SSH, close the client normally and check that its session container disappears from `docker compose ps -a` on the Docker host.

### Back up the diary to a host file

```sh
mkdir -p data/backups
umask 077
docker compose run --rm -T --no-deps training src/cli.ts export - > data/backups/training-export.json
```

Use a new filename for each backup you intend to keep. To restore on another server or a fresh Compose project, put that file in `init/seed.json` before the first run.
