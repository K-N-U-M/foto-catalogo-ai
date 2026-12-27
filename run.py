"""Cross-platform launcher for FotoCatálogo IA."""

from __future__ import annotations

import argparse
import socket
import threading
import time
import webbrowser

import uvicorn


def find_free_port(host: str, preferred_port: int, max_tries: int = 20) -> int:
    for offset in range(max_tries):
        candidate = preferred_port + offset
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                sock.bind((host, candidate))
                return candidate
            except OSError:
                continue
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind((host, 0))
        return int(sock.getsockname()[1])


def open_browser_later(url: str, delay: float = 1.2) -> None:
    def _open() -> None:
        time.sleep(delay)
        try:
            webbrowser.open(url)
        except Exception:
            pass

    threading.Thread(target=_open, daemon=True).start()


def main() -> None:
    parser = argparse.ArgumentParser(description="FotoCatálogo IA — servidor web local")
    parser.add_argument("--host", default="127.0.0.1", help="Dirección local (por defecto 127.0.0.1)")
    parser.add_argument("--port", type=int, default=8765, help="Puerto preferido (por defecto 8765)")
    parser.add_argument("--no-browser", action="store_true", help="No abrir el navegador automáticamente")
    args = parser.parse_args()

    port = find_free_port(args.host, args.port)
    url = f"http://{args.host}:{port}"
    print("=" * 60)
    print("  FotoCatálogo IA — Gestor local de fotos con IA gratuita")
    print(f"  Interfaz disponible en: {url}")
    print("  Pulsa Ctrl+C en esta ventana para detener el servidor.")
    print("=" * 60)

    if not args.no_browser:
        open_browser_later(url)

    uvicorn.run(
        "backend.main:app",
        host=args.host,
        port=port,
        log_level="info",
    )


if __name__ == "__main__":
    main()
