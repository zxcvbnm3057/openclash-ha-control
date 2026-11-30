"""Generate and sign short lived bridge credentials without exposing keys."""

import secrets
import time

import jwt
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from homeassistant.helpers.storage import Store

from .const import DOMAIN


def generate_key_pair():
    """Run in an executor; retain the private PEM only in memory during setup."""
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    private = key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                serialization.NoEncryption()).decode("ascii")
    public = key.public_key().public_bytes(serialization.Encoding.PEM,
                                          serialization.PublicFormat.SubjectPublicKeyInfo).decode("ascii")
    return private, public


def load_private_key(pem):
    key = serialization.load_pem_private_key(pem.encode("ascii"), password=None)
    if not isinstance(key, rsa.RSAPrivateKey) or key.key_size < 2048:
        raise ValueError("Invalid bridge signing key")
    return key


def sign_token(key, scope):
    if scope not in ("read", "control"):
        raise ValueError("Invalid bridge scope")
    now = int(time.time())
    claims = {"iss": "openclash-ha-control", "aud": "openclash-ha-bridge",
              "iat": now, "nbf": now, "exp": now + 60,
              "jti": secrets.token_hex(16), "scope": scope}

    return jwt.encode(claims, key, algorithm="RS256")


def key_store(hass, reference):
    # Private stores use HA's owner-only file permissions and are never config-entry data.
    return Store(hass, 1, f"{DOMAIN}.key.{reference}", private=True)
