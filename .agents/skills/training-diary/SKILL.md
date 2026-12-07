---
name: training-diary
description: Record or correct workouts and body measurements through the training MCP. Use for pasted workout tables, set-by-set notes, and requests such as "bitte aufzeichnen", "eintragen", or "log this workout".
---

# Record training data

Discover the current `mcp__training` tool schemas. Use the connected server for diary writes.

## Workouts

1. Resolve the date in the user's timezone and use the stated A/B/C day. Read `get_training` with `view: "workouts"` for that date. Read the relevant plan when needed to match established exercise names or understand a substitution.
2. Parse the workout, including tables pasted as individual cells. Ignore empty cells and HTML whitespace entities. Map a range such as `3 x 6–8` to the prescription and `8,8,7` to three actual sets in that order. Treat a column labeled `Max` as the working load only when the context supports that reading. Apply a single reported working load to the listed sets unless the user supplied different set loads. Keep unknown loads or reps null. Preserve actual reps even outside the target range.
3. Record the exercise actually performed and retain any notes the user supplied. Put session feedback and substitutions in the workout note when appropriate. Keep the current plan unchanged unless separately asked to edit it.
4. Save with `save_workout`. Use a stable ID such as `YYYY-MM-DD-A` for the first session of that day type. Confirm an identical stored entry without creating it again. For a clearly requested correction, use `correct` and send the full original record with the requested edits and original ID. For an explicitly separate session, use a distinct stable ID. Clarify a conflicting entry if the intent is unclear. After an uncertain write, check the date again before retrying with the same ID and payload.

## Body measurements

Read `get_training` with `view: "metrics"` for the relevant date. Use `save_metrics` with a stable ID, weight in kg, and neck or abdomen in cm. Retain the original ID and untouched fields for corrections. Store only supplied values.

## Confirmation

Check the write result and confirm the stored date and what was recorded. Ask only about missing or ambiguous information that changes the meaning or identity of the entry.
