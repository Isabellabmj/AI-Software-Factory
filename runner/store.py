"""Durable task admission and results."""

from contextlib import closing
import hashlib
import json
import sqlite3
import time
import uuid


class Busy(Exception):
    pass


class Store:
    def __init__(self, path):
        self.path = path
        with closing(self.connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            columns = db.execute("PRAGMA table_info(tasks)").fetchall()
            legacy = columns and all(column["name"] != "restart_from" for column in columns)
            if legacy:
                db.execute("ALTER TABLE tasks RENAME TO legacy_tasks")
            db.execute("""
                CREATE TABLE IF NOT EXISTS tasks (
                    run_id TEXT PRIMARY KEY,
                    issue_id INTEGER NOT NULL,
                    spec_hash TEXT NOT NULL,
                    specification TEXT NOT NULL,
                    phase TEXT NOT NULL,
                    result TEXT,
                    acknowledged INTEGER NOT NULL DEFAULT 0,
                    restart_from TEXT UNIQUE
                )
            """)
            if legacy:
                db.execute("""
                    INSERT INTO tasks (run_id, issue_id, spec_hash, specification, phase, result, acknowledged)
                    SELECT run_id, issue_id, spec_hash, specification, phase, result, acknowledged
                    FROM legacy_tasks ORDER BY rowid
                """)
                db.execute("DROP TABLE legacy_tasks")
            fields = {column["name"] for column in db.execute("PRAGMA table_info(tasks)")}
            for field in ("started_at", "finished_at"):
                if field not in fields:
                    db.execute(f"ALTER TABLE tasks ADD COLUMN {field} REAL")
            db.execute("""
                CREATE UNIQUE INDEX IF NOT EXISTS one_original_submission
                ON tasks (issue_id, spec_hash) WHERE restart_from IS NULL
            """)
            db.execute("""
                CREATE UNIQUE INDEX IF NOT EXISTS one_active_task
                ON tasks ((1)) WHERE phase IN ('Queued', 'Running')
            """)

    def connect(self):
        db = sqlite3.connect(self.path, timeout=5)
        db.row_factory = sqlite3.Row
        return db

    def submit(self, issue_id, specification, restart_from=None, *, recover_only=False):
        digest = hashlib.sha256(specification.encode("utf-8")).hexdigest()
        with closing(self.connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            if restart_from is None:
                existing = db.execute("""
                    SELECT * FROM tasks WHERE issue_id = ? AND spec_hash = ? AND restart_from IS NULL
                """, (issue_id, digest)).fetchone()
            else:
                existing = db.execute("SELECT * FROM tasks WHERE restart_from = ?", (restart_from,)).fetchone()
            if existing:
                if existing["issue_id"] != issue_id or existing["spec_hash"] != digest:
                    if recover_only:
                        return None, False
                    raise Busy("Restart does not match the recorded submission")
                return self.public(existing), False
            if recover_only:
                return None, False
            if db.execute("SELECT 1 FROM tasks WHERE phase IN ('Queued', 'Running')").fetchone():
                raise Busy("Another development task is active")
            latest = db.execute(
                "SELECT * FROM tasks WHERE issue_id = ? ORDER BY rowid DESC LIMIT 1", (issue_id,),
            ).fetchone()
            if restart_from is not None:
                # GitHub can mark an issue Stuck after its Runner result was handled.
                if (not latest or latest["run_id"] != restart_from or
                        (latest["phase"] != "Stuck" and
                         not (latest["phase"] in ("Done", "Question") and latest["acknowledged"]))):
                    raise Busy("Restart must reference the latest eligible run")
            elif latest and latest["phase"] == "Done":
                raise Busy("This issue already has a Done result")
            run_id = uuid.uuid4().hex
            row = db.execute("""
                INSERT INTO tasks (run_id, issue_id, spec_hash, specification, phase, restart_from)
                VALUES (?, ?, ?, ?, 'Queued', ?) RETURNING *
            """, (run_id, issue_id, digest, specification, restart_from)).fetchone()
            return self.public(row), True

    def claim(self):
        with closing(self.connect()) as db, db:
            row = db.execute("UPDATE tasks SET phase = 'Running', started_at = ? WHERE phase = 'Queued' RETURNING *",
                             (time.time(),)).fetchone()
            if not row:
                return None
            # Keep requiring PR feedback across Question and Stuck retries.
            prior_done = db.execute(
                "SELECT 1 FROM tasks WHERE issue_id = ? AND phase = 'Done' LIMIT 1",
                (row["issue_id"],),
            ).fetchone()
            return dict(row, requires_feedback=prior_done is not None)

    def finish(self, run_id, result):
        with closing(self.connect()) as db, db:
            db.execute("UPDATE tasks SET phase = ?, result = ?, finished_at = ? WHERE run_id = ? AND phase = 'Running'",
                       (result["status"], json.dumps(result), time.time(), run_id))

    def recover(self):
        result = stuck("Runner restarted before the result was recorded. Check the branch before retrying.")
        with closing(self.connect()) as db, db:
            db.execute("UPDATE tasks SET phase = 'Stuck', result = ?, finished_at = ? WHERE phase IN ('Queued', 'Running')",
                       (json.dumps(result), time.time()))

    def history(self):
        with closing(self.connect()) as db:
            return [dict(row) for row in db.execute("""
                SELECT run_id, issue_id, phase AS status,
                       coalesce(json_array_length(result, '$.questions'), 0) AS questions,
                       finished_at - started_at AS seconds
                FROM tasks ORDER BY rowid
            """)]

    def get(self, run_id):
        with closing(self.connect()) as db:
            row = db.execute("SELECT * FROM tasks WHERE run_id = ?", (run_id,)).fetchone()
            return self.public(row) if row else None

    def acknowledge(self, run_id):
        with closing(self.connect()) as db, db:
            row = db.execute("""
                UPDATE tasks SET acknowledged = 1 WHERE run_id = ? AND result IS NOT NULL RETURNING *
            """, (run_id,)).fetchone()
            return self.public(row) if row else None

    @staticmethod
    def public(row):
        result = json.loads(row["result"]) if row["result"] else {}
        return {
            "run_id": row["run_id"], "issue_id": row["issue_id"], "branch": f'issue-{row["issue_id"]}',
            "status": row["phase"], "summary": result.get("summary"),
            "questions": result.get("questions", []), "errors": result.get("errors", []),
            "acknowledged": bool(row["acknowledged"]),
            **({"validation": result["validation"]} if "validation" in result else {}),
        }


def stuck(message):
    return {"status": "Stuck", "summary": "Development did not complete", "questions": [], "errors": [message]}
