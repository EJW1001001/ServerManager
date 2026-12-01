"""Input validation for values that end up inside shell commands.

Every identifier interpolated into a command executed on the managed host
must pass one of these checks first. Names must start with an alphanumeric
character so they cannot be parsed as command-line options (e.g. ``-rf``).
"""
import re

from fastapi import HTTPException

NAME_RE = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$")
HOST_RE = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9.\-]{0,252}$")


def is_safe_name(value: str) -> bool:
    return bool(value) and bool(NAME_RE.match(value))


def require_safe_name(value: str, detail: str = "Nombre no válido") -> str:
    if not is_safe_name(value):
        raise HTTPException(status_code=400, detail=detail)
    return value


def require_safe_host(value: str) -> str:
    if not value or not HOST_RE.match(value):
        raise HTTPException(status_code=400, detail="Nombre de host o IP no válido")
    return value
