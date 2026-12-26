"""无新增依赖的 RFC 1928 SOCKS5 异步传输，按远端域名建连并共享 connect 超时。"""

import struct
import time
from contextlib import contextmanager

import httpcore
import httpx

ERROR_MAP = (
    (httpcore.ConnectTimeout, httpx.ConnectTimeout),
    (httpcore.ReadTimeout, httpx.ReadTimeout),
    (httpcore.WriteTimeout, httpx.WriteTimeout),
    (httpcore.PoolTimeout, httpx.PoolTimeout),
    (httpcore.TimeoutException, httpx.TimeoutException),
    (httpcore.ConnectError, httpx.ConnectError),
    (httpcore.ReadError, httpx.ReadError),
    (httpcore.WriteError, httpx.WriteError),
    (httpcore.NetworkError, httpx.NetworkError),
    (httpcore.ProxyError, httpx.ProxyError),
    (httpcore.UnsupportedProtocol, httpx.UnsupportedProtocol),
    (httpcore.LocalProtocolError, httpx.LocalProtocolError),
    (httpcore.RemoteProtocolError, httpx.RemoteProtocolError),
    (httpcore.ProtocolError, httpx.ProtocolError),
)


@contextmanager
def _map_errors():
    try:
        yield
    except Exception as exc:
        for source, target in ERROR_MAP:
            if isinstance(exc, source):
                raise target(str(exc)) from exc
        raise


async def _read_exact(stream, count, left):
    buf = bytearray()
    while len(buf) < count:
        chunk = await stream.read(count - len(buf), timeout=left())
        if not chunk:
            raise httpcore.ProxyError("SOCKS5 代理连接提前关闭")
        buf.extend(chunk)
    return bytes(buf)


async def _handshake(stream, host, port, left):
    try:
        target = host.encode("ascii")
    except UnicodeEncodeError:
        raise httpcore.ProxyError("SOCKS5 目标主机名不受支持") from None
    if not 1 <= len(target) <= 255 or not 1 <= port <= 65535:
        raise httpcore.ProxyError("SOCKS5 目标地址不受支持")
    try:
        await stream.write(b"\x05\x01\x00", timeout=left())
        if await _read_exact(stream, 2, left) != b"\x05\x00":
            raise httpcore.ProxyError("SOCKS5 代理拒绝无认证握手")
        connect = b"\x05\x01\x00\x03" + bytes([len(target)]) + target + struct.pack("!H", port)
        await stream.write(connect, timeout=left())
        header = await _read_exact(stream, 4, left)
        if header[0] != 5 or header[1] != 0:
            raise httpcore.ProxyError(f"SOCKS5 代理连接目标失败（{header[1]}）")
        if header[3] == 1:
            await _read_exact(stream, 6, left)
        elif header[3] == 3:
            length = (await _read_exact(stream, 1, left))[0]
            await _read_exact(stream, length + 2, left)
        elif header[3] == 4:
            await _read_exact(stream, 18, left)
        else:
            raise httpcore.ProxyError("SOCKS5 代理响应地址类型不受支持")
    except (httpcore.ReadTimeout, httpcore.WriteTimeout):
        raise httpcore.ConnectTimeout("SOCKS5 代理握手超时") from None
    except (httpcore.ReadError, httpcore.WriteError):
        raise httpcore.ProxyError("SOCKS5 代理握手中断") from None


class Socks5Backend(httpcore.AsyncNetworkBackend):
    def __init__(self, proxy_host, proxy_port, *, backend=None):
        self.proxy_host, self.proxy_port = proxy_host, proxy_port
        self.backend = backend or httpcore.AnyIOBackend()
        self._prewarmed = None

    async def _close_prewarmed(self):
        entry = self._prewarmed
        self._prewarmed = None
        if entry is not None:
            try:
                await entry[2].aclose()
            except Exception:
                pass

    async def _dial(
        self, host, port, timeout=None, local_address=None, socket_options=None
    ):
        end = None if timeout is None else time.monotonic() + timeout

        def left():
            if end is None:
                return None
            remaining = end - time.monotonic()
            if remaining <= 0:
                raise httpcore.ConnectTimeout("SOCKS5 代理握手超时")
            return remaining

        stream = await self.backend.connect_tcp(
            self.proxy_host,
            self.proxy_port,
            timeout=left(),
            local_address=local_address,
            socket_options=socket_options,
        )
        try:
            await _handshake(stream, host, port, left)
        except BaseException:
            try:
                await stream.aclose()
            except Exception:
                pass
            raise
        return stream

    async def prewarm(self, host, port, timeout):
        await self._close_prewarmed()
        stream = await self._dial(host, port, timeout=timeout)
        previous = self._prewarmed
        self._prewarmed = (host, port, stream, time.monotonic() + 5.0)
        if previous is not None:
            try:
                await previous[2].aclose()
            except Exception:
                pass

    async def connect_tcp(
        self, host, port, timeout=None, local_address=None, socket_options=None
    ):
        entry = self._prewarmed
        if entry is not None:
            self._prewarmed = None
            cached_host, cached_port, stream, expires_at = entry
            if (
                cached_host == host
                and cached_port == port
                and local_address is None
                and time.monotonic() < expires_at
            ):
                return stream
            try:
                await stream.aclose()
            except Exception:
                pass
        return await self._dial(
            host,
            port,
            timeout=timeout,
            local_address=local_address,
            socket_options=socket_options,
        )

    async def sleep(self, seconds):
        await self.backend.sleep(seconds)

    async def aclose(self):
        await self._close_prewarmed()


class _ResponseStream(httpx.AsyncByteStream):
    def __init__(self, stream):
        self._stream = stream

    async def __aiter__(self):
        with _map_errors():
            async for part in self._stream:
                yield part

    async def aclose(self):
        with _map_errors():
            await self._stream.aclose()


class Socks5Transport(httpx.AsyncBaseTransport):
    def __init__(self, proxy, *, limits=None, backend=None):
        parsed = httpx.URL(proxy)
        if parsed.scheme != "socks5" or not parsed.host or not parsed.port or parsed.username:
            raise ValueError("SOCKS5 代理地址格式不受支持")
        self._backend = Socks5Backend(parsed.host, parsed.port, backend=backend)
        self._pool = httpcore.AsyncConnectionPool(
            ssl_context=httpx.create_ssl_context(verify=True, trust_env=False),
            max_connections=limits.max_connections if limits else 5,
            max_keepalive_connections=limits.max_keepalive_connections if limits else 2,
            keepalive_expiry=limits.keepalive_expiry if limits else 5.0,
            retries=0,
            network_backend=self._backend,
        )

    async def prepare(self, host, port, timeout):
        with _map_errors():
            await self._backend.prewarm(host, port, timeout)

    async def handle_async_request(self, request):
        core_request = httpcore.Request(
            method=request.method,
            url=httpcore.URL(
                scheme=request.url.raw_scheme,
                host=request.url.raw_host,
                port=request.url.port,
                target=request.url.raw_path,
            ),
            headers=request.headers.raw,
            content=request.stream,
            extensions=request.extensions,
        )
        with _map_errors():
            response = await self._pool.handle_async_request(core_request)
        return httpx.Response(
            status_code=response.status,
            headers=response.headers,
            stream=_ResponseStream(response.stream),
            extensions=response.extensions,
        )

    async def aclose(self):
        with _map_errors():
            try:
                await self._backend.aclose()
            finally:
                await self._pool.aclose()
