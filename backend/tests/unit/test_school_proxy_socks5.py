"""SOCKS5 代理传输、支付错误区分、代理连接超时及提交前代理预检测试。"""

import asyncio
import struct
from contextlib import asynccontextmanager
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import httpcore
import httpx
import pytest
from test_school_proxy import SETTINGS, Clock, FakeStore

from services.common.errors import ErrorCode
from services.common.http import ApiError
from services.common.ids import new_id
from services.school_adapter.application.payment_flow import PaymentFlow
from services.school_adapter.infrastructure.payment_transport import PaymentTransport
from services.school_adapter.infrastructure.proxy import ProxyLease, ProxyPool
from services.school_adapter.infrastructure.proxy_transport import RotatingProxyTransport
from services.school_adapter.infrastructure.socks5 import Socks5Backend, Socks5Transport
from services.school_adapter.infrastructure.transport import Deadline, SchoolTransport


class Limiter:
    @asynccontextmanager
    async def global_slot(self, deadline, **options):
        deadline.remaining()
        yield


class ScriptedStream(httpcore.AsyncNetworkStream):
    def __init__(self, incoming, *, stall=False, fail_write=False, byte_by_byte=False):
        self.incoming = bytearray(incoming)
        self.written = bytearray()
        self.stall, self.fail_write, self.byte_by_byte = stall, fail_write, byte_by_byte
        self.closed = False

    async def read(self, max_bytes, timeout=None):
        if self.stall:
            raise httpcore.ReadTimeout("synthetic stall")
        if not self.incoming:
            return b""
        take = 1 if self.byte_by_byte else min(max_bytes, len(self.incoming))
        data = bytes(self.incoming[:take])
        del self.incoming[:take]
        return data

    async def write(self, buffer, timeout=None):
        if self.fail_write:
            raise httpcore.WriteError("synthetic write failure")
        self.written.extend(buffer)

    async def aclose(self):
        self.closed = True


class ScriptedBackend(httpcore.AsyncNetworkBackend):
    def __init__(self, stream):
        self.stream = stream
        self.targets = []

    async def connect_tcp(self, host, port, timeout=None, local_address=None, socket_options=None):
        self.targets.append((host, port, timeout))
        return self.stream


@pytest.mark.parametrize("bound", [
    b"\x05\x00\x00\x01\x7f\x00\x00\x01\x00\x50",
    b"\x05\x00\x00\x03\x05proxy\x00\x50",
    b"\x05\x00\x00\x04" + b"\x00" * 16 + b"\x00\x50",
])
@patch("socket.getaddrinfo")
def test_socks5_transport_forwards_post_with_content_type_and_cookies(getaddrinfo, bound):
    async def run():
        http_reply = (
            b"HTTP/1.1 200 OK\r\n"
            b"Content-Type: text/html; charset=utf-8\r\n"
            b"Set-Cookie: ASP.NET_SessionId=synthetic; path=/\r\n"
            b"Content-Length: 2\r\n"
            b"Connection: close\r\n\r\n"
            b"ok"
        )
        stream = ScriptedStream(b"\x05\x00" + bound + http_reply, byte_by_byte=True)
        backend = ScriptedBackend(stream)
        transport = Socks5Transport("socks5://8.8.8.8:1080", backend=backend)
        async with httpx.AsyncClient(
            transport=transport, trust_env=False, headers={"Connection": "close"},
        ) as client:
            response = await client.post(
                "http://cwcwx.hbue.edu.cn/zhifu/PayMain.aspx?prePayId=synthetic",
                data={"__VIEWSTATE": "v" * 2048, "cb": "on"},
                headers={
                    "Referer": "http://cwcwx.hbue.edu.cn/zhifu/payAccept.aspx?prePayId=synthetic",
                    "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
                },
                timeout=httpx.Timeout(10, connect=6, pool=2),
            )
        assert response.status_code == 200 and response.text == "ok"
        assert client.cookies.get("ASP.NET_SessionId") == "synthetic"
        assert len(backend.targets) == 1
        assert backend.targets[0][:2] == ("8.8.8.8", 1080)
        assert backend.targets[0][2] == pytest.approx(6, abs=0.5)
        getaddrinfo.assert_not_called()
        host_bytes = b"cwcwx.hbue.edu.cn"
        expected_prefix = (
            b"\x05\x01\x00\x05\x01\x00\x03"
            + bytes([len(host_bytes)])
            + host_bytes
            + struct.pack("!H", 80)
        )
        assert bytes(stream.written).startswith(expected_prefix)
        wire_http = bytes(stream.written[len(expected_prefix):])
        assert b"POST /zhifu/PayMain.aspx?prePayId=synthetic HTTP/1.1" in wire_http
        assert (
            b"content-type: application/x-www-form-urlencoded; charset=utf-8" in wire_http.lower()
        )

    asyncio.run(run())


@pytest.mark.parametrize(("incoming", "options", "expected"), [
    (b"\x05\x02", {}, httpx.ProxyError),
    (b"\x05\x00\x05\x05\x00\x01\x00\x00\x00\x00\x00\x00", {}, httpx.ProxyError),
    (b"\x05\x00\x05\x00\x00\x09", {}, httpx.ProxyError),
    (b"\x05", {}, httpx.ProxyError),
    (b"", {"fail_write": True}, httpx.ProxyError),
    (b"", {"stall": True}, httpx.ConnectTimeout),
])
def test_socks5_handshake_failure_closes_stream_and_maps_to_proxy_errors(
    incoming, options, expected,
):
    async def run():
        stream = ScriptedStream(incoming, **options)
        backend = ScriptedBackend(stream)
        transport = Socks5Transport("socks5://8.8.8.8:1080", backend=backend)
        with pytest.raises(expected):
            async with httpx.AsyncClient(transport=transport, trust_env=False) as client:
                await client.get(
                    "http://cwcwx.hbue.edu.cn/zhifu/payAccept.aspx?prePayId=synthetic",
                    timeout=httpx.Timeout(5, connect=2, pool=2),
                )
        assert stream.closed

    asyncio.run(run())


def test_socks5_backend_rejects_expired_handshake_timeout():
    async def run():
        stream = ScriptedStream(b"\x05\x00")
        backend = Socks5Backend("8.8.8.8", 1080, backend=ScriptedBackend(stream))
        with pytest.raises(httpcore.ConnectTimeout):
            await backend.connect_tcp("cwcwx.hbue.edu.cn", 80, timeout=0)

    asyncio.run(run())


def test_rotating_proxy_retries_socks5_failure_on_get_and_preserves_post_boundary():
    async def run():
        leases = [
            ProxyLease("socks5://8.8.8.8:1080", 1, 100),
            ProxyLease("socks5://1.1.1.1:1080", 2, 100),
        ]

        class Pool:
            def __init__(self):
                self.index, self.invalidated = 0, []

            async def get(self, deadline):
                return leases[self.index]

            async def invalidate(self, lease):
                self.invalidated.append(lease)
                self.index = 1

        streams = [
            ScriptedStream(b"\x05\x00\x05\x01\x00\x01\x00\x00\x00\x00\x00\x00"),
            ScriptedStream(
                b"\x05\x00\x05\x00\x00\x01\x7f\x00\x00\x01\x00\x50"
                b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok"
            ),
        ]

        def factory(**kwargs):
            return Socks5Transport(
                kwargs["proxy"], limits=kwargs.get("limits"),
                backend=ScriptedBackend(streams.pop(0)),
            )

        pool = Pool()
        transport = PaymentTransport(
            Limiter(), transport=RotatingProxyTransport({"http": pool}, factory=factory),
        )
        deadline = Deadline(5)
        async with transport.client() as client:
            response = await transport.request(
                client, "GET",
                "http://cwcwx.hbue.edu.cn/zhifu/payAccept.aspx?prePayId=synthetic",
                deadline,
            )
        assert response.status_code == 200 and response.text == "ok"
        assert pool.invalidated == [leases[0]] and deadline.proxy_retry_used

    asyncio.run(run())


@pytest.mark.parametrize(("failure", "expected_status", "expected_code"), [
    (httpx.ReadTimeout("synthetic"), 504, ErrorCode.SCHOOL_TIMEOUT),
    (httpx.ConnectTimeout("synthetic"), 504, ErrorCode.SCHOOL_TIMEOUT),
    (httpx.ProxyError("synthetic"), 503, ErrorCode.SCHOOL_UNAVAILABLE),
    (httpx.ConnectError("synthetic"), 503, ErrorCode.SCHOOL_UNAVAILABLE),
    (httpx.RemoteProtocolError("synthetic"), 503, ErrorCode.SCHOOL_UNAVAILABLE),
])
def test_payment_transport_distinguishes_timeout_from_connection_errors(
    failure, expected_status, expected_code,
):
    async def run():
        def handler(request):
            raise failure

        transport = PaymentTransport(Limiter(), transport=httpx.MockTransport(handler))
        with pytest.raises(ApiError) as caught:
            async with transport.client() as client:
                await transport.request(
                    client, "POST",
                    "http://cwcwx.hbue.edu.cn/zhifu/PayMain.aspx?prePayId=synthetic",
                    Deadline(5),
                )
        assert (caught.value.status, caught.value.code) == (expected_status, expected_code)

    asyncio.run(run())


@pytest.mark.parametrize(("kind", "url"), [
    (SchoolTransport, "https://sdgl.hbue.edu.cn/api/getInfo"),
    (PaymentTransport, "http://cwcwx.hbue.edu.cn/zhifu/payAccept.aspx?prePayId=synthetic"),
])
def test_proxied_transport_uses_wider_connect_timeout_within_deadline(kind, url):
    async def run():
        seen = []

        def handler(request):
            seen.append(request.extensions["timeout"]["connect"])
            return httpx.Response(200, json={"code": 200})

        pool = SimpleNamespace(
            get=AsyncMock(return_value=ProxyLease("socks5://8.8.8.8:1080", 1, 100)),
            invalidate=AsyncMock(),
        )
        wire = RotatingProxyTransport(
            {"http": pool, "https": pool}, factory=lambda **kw: httpx.MockTransport(handler),
        )
        proxied = kind(Limiter(), transport=wire)
        direct = kind(Limiter(), transport=httpx.MockTransport(handler))
        async with proxied.client() as client:
            await proxied.request(client, "GET", url, Deadline(10))
        async with direct.client() as client:
            await direct.request(client, "GET", url, Deadline(10))
        assert seen[0] == pytest.approx(6, abs=0.2)
        assert seen[1] == pytest.approx(3, abs=0.2)

    asyncio.run(run())


def test_cached_lease_with_mismatched_proxy_scheme_is_rejected():
    async def run():
        clock = Clock()
        store = FakeStore(clock)
        pool = ProxyPool(
            store, SETTINGS, scheme="http",
            transport=httpx.MockTransport(lambda req: httpx.Response(200)), clock=clock,
        )
        stale = ProxyLease("http://8.8.8.8:8080", clock(), clock() + 60)
        store.values[pool.lease_key] = (stale.serialize(), clock() + 60)
        with pytest.raises(ApiError) as caught:
            await pool.get(Deadline(1))
        assert caught.value.code == ErrorCode.DEPENDENCY_UNAVAILABLE

    asyncio.run(run())


def test_payment_flow_checks_proxy_before_reserving_form():
    async def run():
        owner, order = new_id(), new_id()
        command = SimpleNamespace(owner_user_id=owner, order_id=order, step="E01")
        row = {"state": "active", "flow_step": "E02"}
        reserve_form = AsyncMock()
        failed = AsyncMock(return_value="failed")

        class BrokenPool:
            async def get(self, deadline):
                raise ApiError(503, ErrorCode.DEPENDENCY_UNAVAILABLE, "学校代理暂时不可用", True)

        state = SimpleNamespace(
            database=None,
            school_store=Limiter(),
            school_credentials=SimpleNamespace(crypto=None),
            school_proxy_pool={"http": BrokenPool(), "https": BrokenPool()},
            side_effect_policy=SimpleNamespace(payment_form_writes=True),
        )
        flow = PaymentFlow(state)
        flow.ledger = SimpleNamespace(
            get=AsyncMock(return_value={"state": "confirmed"}),
            proof=AsyncMock(),
            payload=lambda order_row: {
                "pay_url": "http://cwcwx.hbue.edu.cn/zhifu/payAccept.aspx?prePayId=synthetic",
                "prepay_id": "synthetic",
            },
        )
        flow.sessions = SimpleNamespace(
            claim=AsyncMock(return_value="lease-1"),
            get=AsyncMock(return_value=row),
            cookies=lambda r: [],
            payload=lambda r: {
                "hidden": {"__VIEWSTATE": "v"},
                "referer": "http://cwcwx.hbue.edu.cn/zhifu/payAccept.aspx?prePayId=synthetic",
            },
            reserve_form=reserve_form,
            failed=failed,
            release=AsyncMock(),
        )
        result = await flow.run(command, principal=object())
        assert result == {"qr_status": "failed", "error_code": ErrorCode.DEPENDENCY_UNAVAILABLE}
        reserve_form.assert_not_awaited()
        failed.assert_awaited_once()

    asyncio.run(run())
