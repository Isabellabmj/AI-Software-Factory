"""Start a command only after the parent has assigned this process to its Windows job."""

import os
import subprocess
import sys


if __name__ == "__main__":
    if sys.stdin.buffer.read(1) != b"1":
        sys.exit(1)
    # Match the parent's delete sharing when reopening its Windows temp file.
    flags = os.O_RDONLY | os.O_BINARY | os.O_TEMPORARY
    with os.fdopen(os.open(sys.argv[1], flags), "rb") as command_input:
        data = command_input.read()
    sys.exit(subprocess.run(sys.argv[2:], input=data, shell=False, check=False).returncode)
