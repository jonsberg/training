#!/usr/bin/env python3
"""Convert a private version 1 or 2 training export to version 3."""
import argparse
import datetime
import json
import math
import os
from pathlib import Path


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f"duplicate JSON field {key!r}")
        result[key] = value
    return result


def require(condition, path, message):
    if not condition:
        raise ValueError(f"{path}: {message}")


def fields(value, path, required, optional=()):
    require(isinstance(value, dict), path, "expected an object")
    missing = set(required) - value.keys()
    unexpected = value.keys() - set(required) - set(optional)
    require(not missing, path, f"missing fields {sorted(missing)}")
    require(not unexpected, path, f"unexpected fields {sorted(unexpected)}")
    return {key: value.get(key) for key in (*required, *optional)}


def string(value, path):
    require(isinstance(value, str) and bool(value), path, "expected nonblank text")


def number(value, path, integer=False):
    valid = type(value) is int or (not integer and type(value) is float and math.isfinite(value))
    require(valid and value >= 0, path, "expected a nonnegative finite number" if not integer else "expected a nonnegative integer")


def date(value, path):
    try:
        require(datetime.date.fromisoformat(value).isoformat() == value, path, "expected YYYY-MM-DD")
    except (ValueError, TypeError):
        raise ValueError(f"{path}: expected a valid YYYY-MM-DD date") from None


def records(values, path, convert, stable_ids=False):
    require(isinstance(values, list), path, "expected an array")
    result = []
    ids = set()
    for index, value in enumerate(values):
        label = f"{path}[{index}]"
        if stable_ids and isinstance(value, dict) and isinstance(value.get("id"), str):
            label += f" (id={value['id']!r})"
        item = convert(value, label)
        if stable_ids:
            require(item["id"] not in ids, label, "duplicate record ID")
            ids.add(item["id"])
        result.append(item)
    return result


def validate_optional(item, path, text=(), numbers=(), integers=()):
    for key in text:
        require(item[key] is None or (isinstance(item[key], str) and bool(item[key])), f"{path}.{key}", "expected nonempty text or null")
    for keys, integer in ((numbers, False), (integers, True)):
        for key in keys:
            if item[key] is not None:
                number(item[key], f"{path}.{key}", integer)


def performed_set(value, path):
    item = fields(value, path, (), ("kg", "reps"))
    validate_optional(item, path, numbers=("kg",), integers=("reps",))
    return item


def exercise(value, path):
    item = fields(value, path, ("exercise", "sets"), ("kg", "note", "prescription"))
    string(item["exercise"], f"{path}.exercise")
    validate_optional(item, path, text=("note",), numbers=("kg",))
    item["sets"] = records(item["sets"], f"{path}.sets", performed_set)
    if item["prescription"] is not None:
        prescription_path = f"{path}.prescription"
        keys = ("sets", "min", "max")
        prescription = fields(item["prescription"], prescription_path, (), keys)
        validate_optional(prescription, prescription_path, integers=keys)
        item["prescription"] = prescription
    return item


def validate_day(item, path):
    require(item["day"] in ("A", "B", "C"), f"{path}.day", "expected A, B, or C")


def workout(value, path):
    item = fields(value, path, ("id", "date", "day", "exercises"), ("minutes", "distanceKm", "note"))
    string(item["id"], f"{path}.id")
    date(item["date"], f"{path}.date")
    validate_day(item, path)
    validate_optional(item, path, text=("note",), numbers=("minutes", "distanceKm"))
    item["exercises"] = records(item["exercises"], f"{path}.exercises", exercise)
    return item


def assignment(value, path):
    item = fields(value, path, ("id", "day", "exercise", "sets", "min", "max"))
    string(item["id"], f"{path}.id")
    string(item["exercise"], f"{path}.exercise")
    validate_day(item, path)
    for key in ("sets", "min", "max"):
        number(item[key], f"{path}.{key}", integer=True)
    require(item["sets"] > 0 and 0 < item["min"] <= item["max"], path, "invalid set count or rep range")
    return item


def measurement(value, path):
    item = fields(value, path, ("id", "measurements"), ("date", "location", "note"))
    string(item["id"], f"{path}.id")
    if item["date"] is not None:
        date(item["date"], f"{path}.date")
    validate_optional(item, path, text=("location", "note"))
    values = item["measurements"]
    require(isinstance(values, dict) and bool(values), f"{path}.measurements", "expected a nonempty object")
    for name, value in values.items():
        string(name, f"{path}.measurements")
        number(value, f"{path}.measurements.{name}")
    return item


def convert(value):
    require(isinstance(value, dict), "backup", "expected an object")
    version = value.get("version")
    require(type(version) is int and version in (1, 2), "backup.version", "expected version 1 or 2")
    required = ("version", "workouts", "plan", "metrics")
    backup = fields(value, "backup", (*required, "context") if version == 2 else required)
    context = backup.get("context", "")
    require(isinstance(context, str), "backup.context", "expected text")
    return {
        "version": 3,
        "workouts": records(backup["workouts"], "workouts", workout, stable_ids=True),
        "plan": records(backup["plan"], "plan", assignment, stable_ids=True),
        "metrics": records(backup["metrics"], "metrics", measurement, stable_ids=True),
        "context": context,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    try:
        source = json.loads(args.source.read_text(encoding="utf-8"), object_pairs_hook=unique_object)
        output = json.dumps(convert(source), ensure_ascii=False, allow_nan=False, indent=2) + "\n"
        with os.fdopen(os.open(args.destination, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), "w", encoding="utf-8") as handle:
            handle.write(output)
    except (OSError, ValueError) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
