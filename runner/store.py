"""Durable task admission and results."""

from contextlib import closing
import hashlib
import json
import sqlite3
import uuid


class Busy(Exception):
    pass


class Store:
    def __init__(self, path):
        self.path = path
        with closing(self.connect()) as db, db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS tasks (
                    run_id TEXT PRIMARY KEY,
                    issue_id INTEGER NOT NULL,
                    spec_hash TEXT NOT NULL,
                    specification TEXT NOT NULL,
                    phase TEXT NOT NULL,
                    result TEXT,
                    acknowledged INTEGER NOT NULL DEFAULT 0,
                    UNIQUE (issue_id, spec_hash)
                );
                CREATE UNIQUE INDEX IF NOT EXISTS one_active_task
                ON tasks ((1)) WHERE phase IN ('Queued', 'Running');
            """)

    def connect(self):
        db = sqlite3.connect(self.path, timeout=5)
        db.row_factory = sqlite3.Row
        return db

    def submit(self, issue_id, specification):
        digest = hashlib.sha256(specification.encode("utf-8")).hexdigest()
        with closing(self.connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            existing = db.execute(
                "SELECT * FROM tasks WHERE issue_id = ? AND spec_hash = ?", (issue_id, digest),
            ).fetchone()
            if existing:
                return self.public(existing), False
            if db.execute("SELECT 1 FROM tasks WHERE phase IN ('Queued', 'Running')").fetchone():
                raise Busy("Another development task is active")
            if db.execute("SELECT 1 FROM tasks WHERE issue_id = ? AND phase = 'Done'", (issue_id,)).fetchone():
                raise Busy("This issue already has a Done result")
            run_id = uuid.uuid4().hex
            row = db.execute("""
                INSERT INTO tasks (run_id, issue_id, spec_hash, specification, phase)
                VALUES (?, ?, ?, ?, 'Queued') RETURNING *
            """, (run_id, issue_id, digest, specification)).fetchone()
            return self.public(row), True

    def claim(self):
        with closing(self.connect()) as db, db:
            row = db.execute("UPDATE tasks SET phase = 'Running' WHERE phase = 'Queued' RETURNING *").fetchone()
            return dict(row) if row else None

    def finish(self, run_id, result):
        with closing(self.connect()) as db, db:
            db.execute("UPDATE tasks SET phase = ?, result = ? WHERE run_id = ? AND phase = 'Running'",
                       (result["status"], json.dumps(result), run_id))

    def recover(self):
        result = stuck("Runner restarted before the result was recorded. Check the branch before retrying.")
        with closing(self.connect()) as db, db:
            db.execute("UPDATE tasks SET phase = 'Stuck', result = ? WHERE phase IN ('Queued', 'Running')",
                       (json.dumps(result),))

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
        }


def stuck(message):
    return {"status": "Stuck", "summary": "Development did not complete", "questions": [], "errors": [message]}
