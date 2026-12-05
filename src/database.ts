import { DatabaseSync } from "node:sqlite";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { backup, validate } from "./schema.ts";
import type { Assignment, Day, Measurement, Workout } from "./schema.ts";

const tables = ["workouts", "plan", "metrics"] as const;
type Snapshot = { version: 3; workouts: Workout[]; plan: Assignment[]; metrics: Measurement[]; context: string };
export const dataDir = fileURLToPath(new URL("../data/", import.meta.url));
export const exerciseKey = (name: string) => name.normalize("NFC").trim().toLowerCase();

export class Diary {
  db: DatabaseSync;

  constructor(
    path = process.env.TRAINING_DB ?? fileURLToPath(new URL("../data/training.db", import.meta.url)),
    { initialize = true, contextPath = fileURLToPath(new URL("../init/context.md", import.meta.url)) } = {},
  ) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    try {
      this.db.exec("PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON");
      if (tables.some(table => this.db.prepare(`PRAGMA table_info(${table})`).all()
        .some(column => column.name === "payload"))) {
        throw new Error("Legacy database detected. Restore a converted version 3 backup into a fresh database.");
      }
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS workouts (
          id TEXT PRIMARY KEY NOT NULL, date TEXT NOT NULL, day TEXT NOT NULL,
          minutes REAL, distanceKm REAL, note TEXT
        ) STRICT;
        CREATE TABLE IF NOT EXISTS exercises (
          workout_id TEXT NOT NULL REFERENCES workouts(id) ON DELETE CASCADE,
          position INTEGER NOT NULL, exercise TEXT NOT NULL, kg REAL, note TEXT,
          has_prescription INTEGER NOT NULL CHECK (has_prescription IN (0, 1)),
          prescribed_sets INTEGER, prescribed_min INTEGER, prescribed_max INTEGER,
          PRIMARY KEY (workout_id, position)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS performed_sets (
          workout_id TEXT NOT NULL, exercise_position INTEGER NOT NULL, position INTEGER NOT NULL,
          kg REAL, reps INTEGER, PRIMARY KEY (workout_id, exercise_position, position),
          FOREIGN KEY (workout_id, exercise_position) REFERENCES exercises(workout_id, position) ON DELETE CASCADE
        ) STRICT;
        CREATE TABLE IF NOT EXISTS plan (
          id TEXT PRIMARY KEY NOT NULL, position INTEGER NOT NULL UNIQUE,
          day TEXT NOT NULL, exercise TEXT NOT NULL, sets INTEGER NOT NULL, min INTEGER NOT NULL, max INTEGER NOT NULL
        ) STRICT;
        CREATE TABLE IF NOT EXISTS metrics (id TEXT PRIMARY KEY NOT NULL, date TEXT, location TEXT, note TEXT) STRICT;
        CREATE TABLE IF NOT EXISTS metric_values (
          metric_id TEXT NOT NULL REFERENCES metrics(id) ON DELETE CASCADE,
          name TEXT NOT NULL, value REAL NOT NULL, PRIMARY KEY (metric_id, name)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS context (id INTEGER PRIMARY KEY CHECK (id = 1), content TEXT NOT NULL) STRICT;
        CREATE TABLE IF NOT EXISTS initialization (id INTEGER PRIMARY KEY CHECK (id = 1)) STRICT;
      `);
      const seed = process.env.TRAINING_SEED;
      if (initialize && seed) this.initialize(seed);
      if (initialize && path !== ":memory:") this.initializeContext(contextPath);
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  transaction<T>(operation: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = operation();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  private workouts(): Workout[] {
    const exercises = this.db.prepare(`SELECT position, exercise, kg, note, has_prescription,
      prescribed_sets, prescribed_min, prescribed_max FROM exercises WHERE workout_id = ? ORDER BY position`);
    const sets = this.db.prepare(`SELECT kg, reps FROM performed_sets
      WHERE workout_id = ? AND exercise_position = ? ORDER BY position`);
    const workouts = this.db.prepare("SELECT * FROM workouts ORDER BY rowid").all() as unknown as Omit<Workout, "exercises">[];
    return workouts.map(workout => ({
      ...workout,
      exercises: exercises.all(workout.id).map(row => ({
        exercise: row.exercise as string,
        kg: row.kg as number | null,
        note: row.note as string | null,
        prescription: row.has_prescription ? {
          sets: row.prescribed_sets as number | null,
          min: row.prescribed_min as number | null,
          max: row.prescribed_max as number | null,
        } : null,
        sets: sets.all(workout.id, row.position).map(set => ({ kg: set.kg as number | null, reps: set.reps as number | null })),
      })),
    }));
  }

  private plan(): Assignment[] {
    return this.db.prepare("SELECT id, day, exercise, sets, min, max FROM plan ORDER BY position").all()
      .map(row => ({ ...row }) as Assignment);
  }

  private measurements(): Measurement[] {
    const values = this.db.prepare("SELECT name, value FROM metric_values WHERE metric_id = ? ORDER BY rowid");
    const measurements = this.db.prepare("SELECT * FROM metrics ORDER BY rowid").all() as unknown as Omit<Measurement, "measurements">[];
    return measurements.map(metric => ({
      ...metric,
      measurements: Object.fromEntries(values.all(metric.id).map(row => [row.name, row.value])),
    }));
  }

  getContext(): string {
    return String(this.db.prepare("SELECT content FROM context WHERE id = 1").get()?.content ?? "");
  }

  setContext(content: string): string {
    this.db.prepare("INSERT INTO context (id, content) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET content = excluded.content")
      .run(content);
    return content;
  }

  save(table: "workouts", record: Workout, mode: "create" | "correct"): Workout;
  save(table: "metrics", record: Measurement, mode: "create" | "correct"): Measurement;
  save(table: "workouts" | "metrics", record: Workout | Measurement, mode: "create" | "correct") {
    return this.transaction(() => {
      const normalized = "exercises" in record ? {
        ...record, minutes: record.minutes ?? null, distanceKm: record.distanceKm ?? null, note: record.note ?? null,
        exercises: record.exercises.map(entry => ({
          ...entry, kg: entry.kg ?? null, note: entry.note ?? null, prescription: entry.prescription ?? null,
        })),
      } : { ...record, location: record.location ?? null, note: record.note ?? null };
      const existing = table === "workouts" ? this.workouts() : this.measurements();
      const current = existing.find(entry => entry.id === record.id);
      if (mode === "create" && current) {
        if (isDeepStrictEqual(current, normalized)) return normalized;
        throw new Error(`ID already exists: ${record.id}`);
      }
      if (mode === "correct" && !current) throw new Error(`Unknown ID: ${record.id}`);
      if ("exercises" in normalized) this.writeWorkout(normalized);
      else this.writeMeasurement(normalized);
      return normalized;
    });
  }

  private writeWorkout(workout: Workout): void {
    this.db.prepare(`INSERT INTO workouts (id, date, day, minutes, distanceKm, note) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET date = excluded.date, day = excluded.day, minutes = excluded.minutes,
      distanceKm = excluded.distanceKm, note = excluded.note`)
      .run(workout.id, workout.date, workout.day, workout.minutes ?? null, workout.distanceKm ?? null, workout.note ?? null);
    this.db.prepare("DELETE FROM exercises WHERE workout_id = ?").run(workout.id);
    const insertExercise = this.db.prepare(`INSERT INTO exercises
      (workout_id, position, exercise, kg, note, has_prescription, prescribed_sets, prescribed_min, prescribed_max)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const insertSet = this.db.prepare(`INSERT INTO performed_sets
      (workout_id, exercise_position, position, kg, reps) VALUES (?, ?, ?, ?, ?)`);
    workout.exercises.forEach((entry, position) => {
      const { prescription } = entry;
      insertExercise.run(workout.id, position, entry.exercise, entry.kg ?? null, entry.note ?? null,
        Number(prescription != null), prescription?.sets ?? null, prescription?.min ?? null, prescription?.max ?? null);
      entry.sets.forEach((set, index) => insertSet.run(workout.id, position, index, set.kg, set.reps));
    });
  }

  private writeMeasurement(metric: Measurement): void {
    this.db.prepare(`INSERT INTO metrics (id, date, location, note) VALUES (?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET date = excluded.date, location = excluded.location, note = excluded.note`)
      .run(metric.id, metric.date, metric.location ?? null, metric.note ?? null);
    this.db.prepare("DELETE FROM metric_values WHERE metric_id = ?").run(metric.id);
    const insert = this.db.prepare("INSERT INTO metric_values (metric_id, name, value) VALUES (?, ?, ?)");
    for (const [name, value] of Object.entries(metric.measurements)) insert.run(metric.id, name, value);
  }

  updatePlan(change: { action: "add"; entry: Assignment; position?: number } |
    { action: "remove"; id: string } |
    { action: "move" | "modify"; id: string; day?: Day; position?: number; sets?: number; min?: number; max?: number }) {
    return this.transaction(() => {
      const plan = this.plan();
      const index = plan.findIndex(entry => entry.id === ("entry" in change ? change.entry.id : change.id));
      if (change.action === "add" && index !== -1) {
        if (isDeepStrictEqual(plan[index], change.entry)) return plan;
        throw new Error(`ID already exists: ${change.entry.id}`);
      }
      if (change.action !== "add" && index === -1) throw new Error(`Unknown plan ID: ${change.id}`);
      if (change.action === "remove") {
        plan.splice(index, 1);
      } else {
        const entry = change.action === "add" ? change.entry : plan[index];
        const next = change.action === "add" ? entry : {
          ...entry, day: change.day ?? entry.day, sets: change.sets ?? entry.sets,
          min: change.min ?? entry.min, max: change.max ?? entry.max,
        };
        if (next.min > next.max) throw new Error("Minimum reps exceed maximum reps");
        if (change.action === "modify") {
          plan[index] = next;
        } else {
          if (index !== -1) plan.splice(index, 1);
          const dayIndices = plan.flatMap((item, i) => item.day === next.day ? [i] : []);
          const position = change.position ?? dayIndices.length;
          if (position > dayIndices.length) throw new Error("Position exceeds the number of exercises on that day");
          plan.splice(dayIndices[position] ?? (dayIndices.at(-1) ?? plan.length - 1) + 1, 0, next);
        }
      }
      this.writePlan(plan);
      return plan;
    });
  }

  snapshot(): Snapshot {
    return this.transaction(() => ({
      version: 3, workouts: this.workouts(), plan: this.plan(), metrics: this.measurements(), context: this.getContext(),
    }));
  }

  restore(input: unknown): void {
    this.transaction(() => {
      if (this.hasRecords()) {
        throw new Error("Database contains data. Restore requires an empty database.");
      }
      this.loadSnapshot(input);
    });
  }

  private initialize(path: string): void {
    this.transaction(() => {
      if (this.db.prepare("SELECT 1 FROM initialization WHERE id = 1").get()) return;
      if (!this.hasRecords()) {
        let seed: string | undefined;
        try {
          seed = readFileSync(path, "utf8");
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
        if (seed !== undefined) this.loadSnapshot(JSON.parse(seed));
      }
      this.db.exec("INSERT INTO initialization (id) VALUES (1)");
    });
  }

  private initializeContext(path: string): void {
    this.transaction(() => {
      if (this.db.prepare("SELECT 1 FROM context WHERE id = 1").get()) return;
      let content: string;
      try {
        content = readFileSync(path, "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
        throw error;
      }
      this.setContext(content);
    });
  }

  private hasRecords(): boolean {
    return tables.some(table => Boolean(this.db.prepare(`SELECT 1 FROM ${table} LIMIT 1`).get())) ||
      Boolean(this.db.prepare("SELECT 1 FROM context WHERE id = 1").get());
  }

  private loadSnapshot(input: unknown): void {
    validate(backup, input);
    const data = input as Snapshot;
    if (data.plan.some(entry => entry.min > entry.max)) throw new Error("Minimum reps exceed maximum reps");
    for (const table of tables) {
      const ids = new Set<string>();
      for (const entry of data[table]) {
        if (ids.has(entry.id)) throw new Error(`Duplicate ID in ${table}: ${entry.id}`);
        ids.add(entry.id);
      }
    }
    for (const workout of data.workouts) this.writeWorkout(workout);
    this.writePlan(data.plan);
    for (const metric of data.metrics) this.writeMeasurement(metric);
    this.setContext(data.context);
  }

  private writePlan(plan: Assignment[]): void {
    this.db.exec("DELETE FROM plan");
    const insert = this.db.prepare("INSERT INTO plan (id, position, day, exercise, sets, min, max) VALUES (?, ?, ?, ?, ?, ?, ?)");
    plan.forEach((entry, position) => insert.run(entry.id, position, entry.day, entry.exercise, entry.sets, entry.min, entry.max));
  }
}
