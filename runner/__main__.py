"""Start the Windows Runner with one background worker."""

from contextlib import contextmanager
from dataclasses import dataclass
import hashlib
import logging
import os
from pathlib import Path
import shutil
import re
from threading import Event, Thread

from waitress import serve

from .app import create_app
from .development import Development
from .processes import CommandError, CommandRunner, WindowsJob
from .store import Store, stuck


@dataclass(frozen=True, repr=False)
class Config:
    state_dir: Path
    git_exe: Path
    docker_exe: Path
    agent_image: str
    model_volume: str
    model_name: str
    api_key: str
    git_token: str
    git_name: str
    git_email: str

    @classmethod
    def from_env(cls):
        state = Path(os.environ.get("RUNNER_STATE_DIR") or
                     Path(os.environ["LOCALAPPDATA"]) / "AI-Software-Factory-Runner").resolve()
        if state.is_relative_to(Path(__file__).resolve().parents[1]):
            raise ValueError("RUNNER_STATE_DIR must be outside the source repository")
        image = os.environ.get("RUNNER_AGENT_IMAGE", "factory-agent:local")
        if not re.fullmatch(r"[a-z0-9][a-z0-9./:_@-]*", image):
            raise ValueError("RUNNER_AGENT_IMAGE must be a Docker image reference")
        volume = os.environ.get("RUNNER_MODEL_VOLUME", "factory-model-socket")
        if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]+", volume):
            raise ValueError("RUNNER_MODEL_VOLUME must be a Docker volume name")
        model = required("RUNNER_MODEL_NAME")
        if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_./:-]*", model):
            raise ValueError("RUNNER_MODEL_NAME must be a model ID")
        api_key = required("RUNNER_API_KEY")
        if len(api_key) < 32 or not api_key.isascii():
            raise ValueError("RUNNER_API_KEY needs at least 32 ASCII characters")
        return cls(
            state, executable("RUNNER_GIT_EXE", "git.exe"), executable("RUNNER_DOCKER_EXE", "docker.exe"),
            image, volume, model,
            api_key, required("RUNNER_GIT_TOKEN"), required("RUNNER_GIT_NAME"), required("RUNNER_GIT_EMAIL"),
        )


def required(name):
    value = os.environ.get(name, "")
    if not value.strip() or any(character in value for character in "\r\n\0"):
        raise ValueError(f"{name} must be set")
    return value


def executable(name, default):
    value = os.environ.get(name) or shutil.which(default)
    if not value:
        raise ValueError(f"Set {name} to the absolute path of a native Windows executable")
    path = Path(value)
    if not path.is_absolute() or path.suffix.casefold() != ".exe" or not path.is_file():
        raise ValueError(f"{name} must identify an absolute .exe file")
    return path.resolve()


@contextmanager
def exclusive_runner(state_dir):
    import msvcrt

    state_dir.mkdir(parents=True, exist_ok=True)
    with (state_dir / "runner.lock").open("a+b") as lock:
        lock.seek(0)
        try:
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        except OSError as error:
            raise RuntimeError("Another Runner owns this state directory") from error
        yield


def worker_loop(store, develop, wake, stop):
    while not stop.is_set():
        wake.wait(1)
        wake.clear()
        if stop.is_set():
            break
        try:
            task = store.claim()
            if not task:
                continue
            try:
                result = develop(task)
            except CommandError as error:
                result = stuck(str(error))
            except Exception:
                # Do not publish arbitrary exceptions or process output that may contain secrets.
                result = stuck("Runner could not complete the task")
            store.finish(task["run_id"], result)
        except Exception:
            logging.error("Runner storage operation failed. Check local storage before restarting.")


def main():
    if os.name != "nt":
        raise SystemExit("The Runner requires Windows")
    config = Config.from_env()
    job_name = "Global\\AI-Software-Factory-" + hashlib.sha256(
        os.path.normcase(str(config.state_dir)).encode(),
    ).hexdigest()
    with exclusive_runner(config.state_dir):
        # Refuse startup while any command from the previous process is still alive.
        with WindowsJob(job_name):
            pass
        store = Store(config.state_dir / "tasks.sqlite3")
        store.recover()
        wake, stop = Event(), Event()
        develop = Development(config, CommandRunner(job_name, stop))
        worker = Thread(target=worker_loop, args=(store, develop, wake, stop), daemon=True)
        worker.start()
        try:
            serve(create_app(store, config.api_key, wake.set),
                  host=os.environ.get("RUNNER_BIND", "127.0.0.1"),
                  port=int(os.environ.get("RUNNER_PORT", "8765")),
                  threads=4, max_request_body_size=256 * 1024)
        finally:
            stop.set()
            wake.set()
            worker.join(timeout=15)
            if worker.is_alive():
                # Do not drop the file lock while the worker is still running.
                # Windows closes the file and Job Object handles at process exit.
                os._exit(1)


if __name__ == "__main__":
    main()
