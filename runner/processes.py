"""Run commands without a shell in a Windows Job Object."""

from contextlib import contextmanager, ExitStack
import ctypes
import logging
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
from ctypes import wintypes


class CommandError(Exception):
    """A safe error message that may be returned over HTTP."""


@contextmanager
def managed_resources():
    """Run every cleanup callback and retain any preceding command failure."""
    resources = ExitStack()
    try:
        yield resources
    except BaseException as error:
        try:
            resources.close()
        except Exception as cleanup_error:
            kind = type(cleanup_error).__name__
            error.add_note(f"Command cleanup also failed ({kind})")
            logging.error("Command cleanup also failed (%s)", kind)
        raise
    else:
        resources.close()


def reap_process(process):
    if process.poll() is None:
        process.kill()
    process.wait(timeout=10)


@contextmanager
def command_file(scratch):
    with managed_resources() as resources:
        file = tempfile.TemporaryFile(dir=scratch)
        path = Path(file.name)

        def wait_until_removed():
            # Windows removes the directory entry after the last inherited
            # handle closes, which can happen after the Job Object is empty.
            deadline = time.monotonic() + 10
            while path.name in os.listdir(path.parent):
                if time.monotonic() >= deadline:
                    raise CommandError("Windows did not remove a temporary command file")
                time.sleep(0.02)

        resources.callback(wait_until_removed)
        resources.enter_context(file)
        yield file


class BasicLimits(ctypes.Structure):
    _fields_ = [
        ("process_time", ctypes.c_longlong), ("job_time", ctypes.c_longlong),
        ("flags", wintypes.DWORD), ("min_working_set", ctypes.c_size_t),
        ("max_working_set", ctypes.c_size_t), ("active_process_limit", wintypes.DWORD),
        ("affinity", ctypes.c_size_t), ("priority_class", wintypes.DWORD),
        ("scheduling_class", wintypes.DWORD),
    ]


class ExtendedLimits(ctypes.Structure):
    _fields_ = [
        ("basic", BasicLimits), ("io", ctypes.c_ulonglong * 6),
        ("process_memory", ctypes.c_size_t), ("job_memory", ctypes.c_size_t),
        ("peak_process_memory", ctypes.c_size_t), ("peak_job_memory", ctypes.c_size_t),
    ]


class Accounting(ctypes.Structure):
    _fields_ = [
        ("times", ctypes.c_longlong * 4), ("page_faults", wintypes.DWORD),
        ("total_processes", wintypes.DWORD), ("active_processes", wintypes.DWORD),
        ("terminated_processes", wintypes.DWORD),
    ]


class WindowsJob:
    def __init__(self, name):
        if os.name != "nt":
            raise RuntimeError("The Runner requires Windows Job Objects")
        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        handle, dword, pointer = wintypes.HANDLE, wintypes.DWORD, ctypes.c_void_p
        self.create = self.function(kernel, "CreateJobObjectW", handle, pointer, wintypes.LPCWSTR)
        self.close = self.function(kernel, "CloseHandle", wintypes.BOOL, handle)
        self.configure = self.function(kernel, "SetInformationJobObject", wintypes.BOOL,
                                       handle, ctypes.c_int, pointer, dword)
        self.query = self.function(kernel, "QueryInformationJobObject", wintypes.BOOL,
                                   handle, ctypes.c_int, pointer, dword, pointer)
        self.open_process = self.function(kernel, "OpenProcess", handle, dword, wintypes.BOOL, dword)
        self.assign = self.function(kernel, "AssignProcessToJobObject", wintypes.BOOL, handle, handle)
        self.terminate = self.function(kernel, "TerminateJobObject", wintypes.BOOL, handle, wintypes.UINT)
        self.handle = self.check(self.create(None, name))
        try:
            if self.active():
                raise CommandError("A previous command's processes have not stopped")
            limits = ExtendedLimits()
            limits.basic.flags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            self.check(self.configure(self.handle, 9, ctypes.byref(limits), ctypes.sizeof(limits)))
        except BaseException:
            self.close(self.handle)
            raise

    @staticmethod
    def function(kernel, name, result, *arguments):
        function = getattr(kernel, name)
        function.restype, function.argtypes = result, arguments
        return function

    @staticmethod
    def check(value):
        if not value:
            raise ctypes.WinError(ctypes.get_last_error())
        return value

    def active(self):
        accounting = Accounting()
        self.check(self.query(self.handle, 1, ctypes.byref(accounting), ctypes.sizeof(accounting), None))
        return accounting.active_processes

    def add(self, pid):
        process = self.check(self.open_process(0x0101, False, pid))  # SET_QUOTA | TERMINATE
        try:
            self.check(self.assign(self.handle, process))
        finally:
            self.close(process)

    def stop(self):
        if self.active():
            self.check(self.terminate(self.handle, 1))
            deadline = time.monotonic() + 10
            while self.active():
                if time.monotonic() >= deadline:
                    raise CommandError("Windows did not confirm that the command stopped")
                time.sleep(0.02)

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.check(self.close(self.handle))


def windows_environment():
    """Pass Windows runtime settings, excluding Runner and Git credentials."""
    allowed = {
        "SYSTEMROOT", "WINDIR", "SYSTEMDRIVE", "PATH", "PATHEXT", "COMSPEC",
        "USERPROFILE", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP", "HOMEDRIVE", "HOMEPATH",
        "PROGRAMDATA", "PROGRAMFILES", "PROGRAMFILES(X86)", "PROGRAMW6432",
    }
    return {key: value for key, value in os.environ.items() if key.upper() in allowed}


class CommandRunner:
    def __init__(self, job_name, stop=None):
        self.job_name = job_name
        self.stop = stop

    def run(self, args, *, cwd, env, scratch, name, timeout=120, data=b"", allowed=(0,),
            capture=True, merge_stderr=False, output_limit=None, during_shutdown=False):
        gate = Path(__file__).with_name("process_gate.py").resolve()
        try:
            if not during_shutdown and self.stop is not None and self.stop.is_set():
                raise CommandError("Runner stopped before the command could start")
            with managed_resources() as resources:
                command_input = resources.enter_context(command_file(scratch))
                output = resources.enter_context(command_file(scratch)) if capture else subprocess.DEVNULL
                job = resources.enter_context(WindowsJob(self.job_name))
                command_input.write(data)
                command_input.flush()
                with managed_resources() as process_resources:
                    process = subprocess.Popen(
                        [sys.executable, "-I", str(gate), command_input.name, *map(str, args)],
                        cwd=cwd, env=env, stdin=subprocess.PIPE, stdout=output,
                        stderr=subprocess.STDOUT if merge_stderr else subprocess.DEVNULL, shell=False,
                    )
                    process_resources.callback(reap_process, process)
                    process_resources.callback(process.stdin.close)
                    process_resources.callback(job.stop)
                    job.add(process.pid)
                    process.stdin.write(b"1")
                    process.stdin.close()
                    deadline = time.monotonic() + timeout
                    while process.poll() is None:
                        if not during_shutdown and self.stop is not None and self.stop.is_set():
                            raise CommandError(f"{name} interrupted by Runner shutdown")
                        if output_limit is not None and os.fstat(output.fileno()).st_size > output_limit:
                            raise CommandError(f"{name} exceeded its output limit")
                        remaining = deadline - time.monotonic()
                        if remaining <= 0:
                            raise subprocess.TimeoutExpired(name, timeout)
                        time.sleep(min(0.05, remaining))
                if process.returncode not in allowed:
                    raise CommandError(f"{name} exited with code {process.returncode}")
                if capture:
                    if output_limit is not None and os.fstat(output.fileno()).st_size > output_limit:
                        raise CommandError(f"{name} exceeded its output limit")
                    output.seek(0)
                    if merge_stderr:
                        output.seek(max(0, output.seek(0, os.SEEK_END) - 65536))
                    return process.returncode, output.read()
                return process.returncode, b""
        except subprocess.TimeoutExpired as error:
            raise CommandError(f"{name} timed out after {timeout} seconds") from error
        except OSError as error:
            raise CommandError(f"{name} could not run safely on Windows") from error
