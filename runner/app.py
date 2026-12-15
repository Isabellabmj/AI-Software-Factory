"""Authenticated Flask endpoints. Work runs outside the request thread."""

import hmac
import re
import sqlite3

from flask import Flask, request, url_for

from .store import Busy


def create_app(store, api_key, wake_worker):
    app = Flask(__name__)
    app.config["MAX_CONTENT_LENGTH"] = 256 * 1024

    @app.before_request
    def authenticate():
        supplied = request.headers.get("X-API-Key", "")
        if not hmac.compare_digest(supplied.encode("utf-8"), api_key.encode("utf-8")):
            return {"error": "Unauthorized"}, 401

    @app.errorhandler(sqlite3.Error)
    def unavailable(_error):
        return {"error": "Task storage unavailable"}, 503

    @app.errorhandler(413)
    def too_large(_error):
        return {"error": "Request is too large"}, 413

    @app.get("/history")
    def history():
        return {"runs": store.history()}

    @app.post("/tasks")
    def submit():
        if not request.is_json:
            return {"error": "Expected application/json"}, 415
        payload = request.get_json(silent=True)
        required = {"issue_id", "specification"}
        if not isinstance(payload, dict) or set(payload) - {"restart_from", "recover_only"} != required:
            return {"error": "Expected issue_id and specification"}, 400
        issue_id, specification = payload["issue_id"], payload["specification"]
        recover_only = payload.get("recover_only", False)
        if type(recover_only) is not bool:
            return {"error": "recover_only must be a boolean"}, 400
        restart_from = payload.get("restart_from")
        if "restart_from" in payload and (
            not isinstance(restart_from, str) or not re.fullmatch(r"[a-f0-9]{32}", restart_from)
        ):
            return {"error": "restart_from must be a run ID"}, 400
        if type(issue_id) is not int or not 1 <= issue_id <= 2**53 - 1:
            return {"error": "issue_id must be a positive safe integer"}, 400
        if not isinstance(specification, str) or not specification.strip() or "\0" in specification:
            if recover_only:
                return {"error": "No matching submission"}, 404
            return {"error": "specification must be nonempty text"}, 400
        try:
            specification_size = len(specification.encode("utf-8"))
        except UnicodeError:
            if recover_only:
                return {"error": "No matching submission"}, 404
            return {"error": "specification must be valid UTF-8"}, 400
        if specification_size > 64 * 1024:
            if recover_only:
                return {"error": "No matching submission"}, 404
            return {"error": "specification exceeds 64 KiB"}, 400
        try:
            result, created = store.submit(issue_id, specification, restart_from, recover_only=recover_only)
        except Busy as error:
            return {"error": str(error)}, 409
        if result is None:
            return {"error": "No matching submission"}, 404
        if created:
            wake_worker()
        return result, 202 if created else 200, {"Location": url_for("result", run_id=result["run_id"])}

    @app.get("/tasks/<run_id>")
    def result(run_id):
        found = store.get(run_id) if re.fullmatch(r"[a-f0-9]{32}", run_id) else None
        return found if found else ({"error": "Task not found"}, 404)

    @app.post("/tasks/<run_id>/ack")
    def acknowledge(run_id):
        found = store.get(run_id) if re.fullmatch(r"[a-f0-9]{32}", run_id) else None
        if not found:
            return {"error": "Task not found"}, 404
        acknowledged = store.acknowledge(run_id)
        return acknowledged if acknowledged else ({"error": "Task has no result yet"}, 409)

    return app
