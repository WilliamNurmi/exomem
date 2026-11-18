from __future__ import annotations

import ctypes
import sys

from app.settings import read_required_bool_parameter


def _deny_window_server_connections() -> None:
    """Deny WindowServer (SkyLight) connections before torch initialises Metal/MPS (macOS only).

    MPSGraph calls MTLCreateSystemDefaultDevice on every new graph specialization,
    which opens a SkyLight connection to WindowServer from this headless service.
    The service never drains that connection's notification datagrams, display-wake
    EDR broadcasts accumulate in it, and a full buffer livelocks WindowServer's main
    thread until watchdogd kills it, which takes down the whole macOS login
    session. With connections
    denied, Metal uses its sessionless path (as over SSH); MPS stays fully
    functional and the process holds no WindowServer connection at all.

    The metalDenyWindowServer gate lives in config/parameter-registry.json and is
    read via app.settings, which is torch-free, so this keeps the pre-torch
    ordering that the preamble requires.
    """
    if sys.platform != "darwin":
        return
    if not read_required_bool_parameter("metalDenyWindowServer"):
        return
    skylight = ctypes.CDLL("/System/Library/PrivateFrameworks/SkyLight.framework/SkyLight")
    deny = skylight.SLSSetDenyWindowServerConnections
    deny.argtypes = [ctypes.c_bool]
    deny.restype = ctypes.c_int32
    result = int(deny(True))
    if result != 0:
        raise RuntimeError(
            f"SLSSetDenyWindowServerConnections(True) failed with CGError {result}; "
            "refusing to run Metal/MPS with a WindowServer-connectable process."
        )
    main_connection = skylight.SLSMainConnectionID
    main_connection.restype = ctypes.c_uint32
    existing = int(main_connection())
    if existing:
        raise RuntimeError(
            f"WindowServer connection {existing} was already open before the deny call; "
            "_deny_window_server_connections() must run before any CoreGraphics/Metal use."
        )


_deny_window_server_connections()

from urllib.parse import urlparse

import uvicorn

from app.main import app
from app.settings import get_settings, read_required_string_parameter


def main() -> None:
    settings = get_settings()
    endpoint = read_required_string_parameter("embeddingServiceEndpoint")
    host, port = parse_bind_target(endpoint)
    uvicorn.run(app, host=host, port=port, access_log=settings.access_log)


def parse_bind_target(endpoint: str) -> tuple[str, int]:
    parsed = urlparse(endpoint)

    if parsed.scheme not in {"http", "https"}:
        raise ValueError(
            f"Invalid embedding service endpoint scheme '{parsed.scheme}' in '{endpoint}'."
        )

    if parsed.hostname is None:
        raise ValueError(
            f"Embedding service endpoint must include a hostname: '{endpoint}'."
        )

    if parsed.port is not None:
        return parsed.hostname, parsed.port

    return parsed.hostname, 80 if parsed.scheme == "http" else 443


if __name__ == "__main__":
    main()
