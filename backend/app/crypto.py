"""Encryption at rest for the service-credentials vault.

Service credentials must be shown back to administrators (it is a vault,
not a login table), so they cannot be hashed. They are encrypted with
Fernet (AES-128-CBC + HMAC-SHA256) using ``CREDENTIALS_ENCRYPTION_KEY``.
Stored values carry a version prefix so legacy plaintext rows can be
detected and migrated.
"""
import hmac

from cryptography.fernet import Fernet, InvalidToken

from .config import settings

PREFIX = "enc:v1:"

_fernet = Fernet(settings.credentials_encryption_key.encode())


class DecryptionError(RuntimeError):
    """The stored value could not be decrypted (wrong key or corrupted data)."""


def is_encrypted(stored: str | None) -> bool:
    return bool(stored) and stored.startswith(PREFIX)


def encrypt_secret(plaintext: str) -> str:
    return PREFIX + _fernet.encrypt(plaintext.encode("utf-8")).decode("ascii")


def decrypt_secret(stored: str) -> str:
    if not is_encrypted(stored):
        raise DecryptionError("Value is not encrypted (run the migration in init_db)")
    try:
        return _fernet.decrypt(stored[len(PREFIX):].encode("ascii")).decode("utf-8")
    except InvalidToken as exc:
        raise DecryptionError("Invalid token: wrong CREDENTIALS_ENCRYPTION_KEY or corrupted value") from exc


def secret_matches(stored: str, candidate: str) -> bool:
    """Decrypt ``stored`` and compare it with ``candidate`` in constant time."""
    try:
        plaintext = decrypt_secret(stored)
    except DecryptionError:
        return False
    return hmac.compare_digest(plaintext.encode("utf-8"), candidate.encode("utf-8"))
