"""Service credentials are encrypted at rest and verified in constant time."""
from app.crypto import PREFIX, decrypt_secret, encrypt_secret, secret_matches
from app.database import get_db_connection, init_db

from .conftest import auth_header

SERVICE = "web-app"


def _stored_password(cred_id: int) -> str:
    conn = get_db_connection()
    row = conn.execute("SELECT password FROM service_credentials WHERE id = ?", (cred_id,)).fetchone()
    conn.close()
    return row["password"]


def test_encrypt_roundtrip_and_compare():
    token = encrypt_secret("s3cret")
    assert token.startswith(PREFIX) and "s3cret" not in token
    assert decrypt_secret(token) == "s3cret"
    assert secret_matches(token, "s3cret")
    assert not secret_matches(token, "s3cret ")
    assert not secret_matches("plaintext-value", "plaintext-value")


def test_credentials_are_stored_encrypted_and_returned_decrypted(client):
    h = auth_header("admin")
    r = client.post("/api/service-credentials", headers=h, json={
        "service": SERVICE, "label": "Admin", "username": "admin", "password": "p@ss w0rd"})
    assert r.status_code == 200
    cred_id = r.json()["id"]

    stored = _stored_password(cred_id)
    assert stored.startswith(PREFIX)
    assert "p@ss w0rd" not in stored

    listed = client.get(f"/api/service-credentials/{SERVICE}", headers=h).json()
    assert any(c["id"] == cred_id and c["password"] == "p@ss w0rd" for c in listed)

    assert client.put(f"/api/service-credentials/{cred_id}", headers=h, json={"password": "new-pass"}).status_code == 200
    assert decrypt_secret(_stored_password(cred_id)) == "new-pass"
    assert client.delete(f"/api/service-credentials/{cred_id}", headers=h).status_code == 200


def test_verify_endpoint_decrypts_and_compares(client):
    h = auth_header("admin")
    cred_id = client.post("/api/service-credentials", headers=h, json={
        "service": SERVICE, "label": "FTP", "username": "ftpuser", "password": "s3cret"}).json()["id"]

    ok = client.post("/api/auth/verify", json={"service": SERVICE, "username": "ftpuser", "password": "s3cret"})
    assert ok.json() == {"valid": True, "username": "ftpuser"}
    bad = client.post("/api/auth/verify", json={"service": SERVICE, "username": "ftpuser", "password": "nope"})
    assert bad.json() == {"valid": False}

    client.delete(f"/api/service-credentials/{cred_id}", headers=h)


def test_unknown_service_is_rejected(client):
    h = auth_header("admin")
    r = client.post("/api/service-credentials", headers=h, json={
        "service": "not-configured", "label": "x", "username": "x", "password": "x"})
    assert r.status_code == 400
    assert client.get("/api/service-credentials/not-configured", headers=h).status_code == 400


def test_legacy_plaintext_rows_are_migrated(client):
    conn = get_db_connection()
    cur = conn.execute(
        "INSERT INTO service_credentials (service, label, username, password) VALUES (?, ?, ?, ?)",
        (SERVICE, "Legacy", "legacy-user", "legacy-plain"),
    )
    cred_id = cur.lastrowid
    conn.commit()
    conn.close()

    init_db()  # runs the idempotent migration

    stored = _stored_password(cred_id)
    assert stored.startswith(PREFIX)
    assert decrypt_secret(stored) == "legacy-plain"
    ok = client.post("/api/auth/verify", json={"service": SERVICE, "username": "legacy-user", "password": "legacy-plain"})
    assert ok.json()["valid"] is True

    init_db()  # running it again must not double-encrypt
    assert decrypt_secret(_stored_password(cred_id)) == "legacy-plain"

    client.delete(f"/api/service-credentials/{cred_id}", headers=auth_header("admin"))
