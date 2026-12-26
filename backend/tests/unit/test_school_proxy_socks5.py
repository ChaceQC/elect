"""SOCKS5 代理传输、支付错误区分、代理连接超时及提交前代理预检测试。"""

import asyncio
import io
import json
import logging
import struct
from contextlib import asynccontextmanager
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import httpcore
import httpx
import pytest
from PIL import Image
from test_school_proxy import SETTINGS, Clock, FakeStore

from services.common.errors import ErrorCode
from services.common.http import ApiError
from services.common.ids import new_id
from services.common.logging import SafeFormatter, logger
from services.school_adapter.application.payment_flow import PaymentFlow
from services.school_adapter.infrastructure.payment_protocol import qr_url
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
        self.streams = list(stream) if isinstance(stream, list) else [stream]
        self.targets = []

    async def connect_tcp(self, host, port, timeout=None, local_address=None, socket_options=None):
        self.targets.append((host, port, timeout))
        return self.streams.pop(0) if len(self.streams) > 1 else self.streams[0]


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
            await proxied.request(client, "GET", url, Deadline(15))
        async with direct.client() as client:
            await direct.request(client, "GET", url, Deadline(15))
        async with proxied.client() as client:
            await proxied.request(client, "GET", url, Deadline(4))
        assert seen[0] == pytest.approx(10, abs=0.2)
        assert seen[1] == pytest.approx(3, abs=0.2)
        assert seen[2] == pytest.approx(4, abs=0.2)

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


def _ok_handshake():
    return b"\x05\x00\x05\x00\x00\x01\x7f\x00\x00\x01\x00\x50"


def test_socks5_backend_prewarm_reuses_expires_mismatches_and_closes():
    async def run():
        s1 = ScriptedStream(_ok_handshake())
        s2 = ScriptedStream(_ok_handshake())
        s3 = ScriptedStream(_ok_handshake())
        s4 = ScriptedStream(_ok_handshake())
        s5 = ScriptedStream(_ok_handshake())
        s6 = ScriptedStream(_ok_handshake())
        raw = ScriptedBackend([s1, s2, s3, s4, s5, s6])
        backend = Socks5Backend("8.8.8.8", 1080, backend=raw)

        # 命中预热流：零次新拨号，复用同一条 stream；消费后再次连接需重新拨号。
        await backend.prewarm("cwcwx.hbue.edu.cn", 80, timeout=5)
        assert len(raw.targets) == 1
        got = await backend.connect_tcp("cwcwx.hbue.edu.cn", 80, timeout=5)
        assert got is s1 and len(raw.targets) == 1 and not s1.closed
        got2 = await backend.connect_tcp("cwcwx.hbue.edu.cn", 80, timeout=5)
        assert got2 is s2 and len(raw.targets) == 2

        # 目标端口不匹配：关闭旧预热流并重新拨号。
        await backend.prewarm("cwcwx.hbue.edu.cn", 80, timeout=5)
        assert len(raw.targets) == 3
        got3 = await backend.connect_tcp("cwcwx.hbue.edu.cn", 443, timeout=5)
        assert s3.closed and got3 is s4 and len(raw.targets) == 4

        # 预热流过期：关闭旧预热流并重新拨号。
        await backend.prewarm("cwcwx.hbue.edu.cn", 80, timeout=5)
        assert len(raw.targets) == 5
        host, port, stream, _ = backend._prewarmed
        backend._prewarmed = (host, port, stream, 0.0)
        got4 = await backend.connect_tcp("cwcwx.hbue.edu.cn", 80, timeout=5)
        assert s5.closed and got4 is s6 and len(raw.targets) == 6

        # aclose() 清理未消费的预热流（通过 Socks5Transport 联动关闭）。
        unconsumed = ScriptedStream(_ok_handshake())
        transport = Socks5Transport("socks5://8.8.8.8:1080", backend=ScriptedBackend(unconsumed))
        await transport.prepare("cwcwx.hbue.edu.cn", 80, timeout=5)
        assert not unconsumed.closed
        await transport.aclose()
        assert unconsumed.closed and transport._backend._prewarmed is None

    asyncio.run(run())


@pytest.mark.parametrize(("incoming", "options"), [
    (b"", {"stall": True}),
    (b"\x05\x02", {}),
])
def test_rotating_proxy_prepare_rotates_on_failure_and_post_reuses_prewarmed_stream(
    incoming, options,
):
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

        bad_stream = ScriptedStream(incoming, **options)
        good_stream = ScriptedStream(
            _ok_handshake()
            + b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok"
        )
        backends = [ScriptedBackend(bad_stream), ScriptedBackend(good_stream)]
        created = []

        def factory(**kwargs):
            backend = backends[len(created)]
            created.append(backend)
            return Socks5Transport(kwargs["proxy"], limits=kwargs.get("limits"), backend=backend)

        pool = Pool()
        wire = RotatingProxyTransport({"http": pool}, factory=factory)
        transport = PaymentTransport(Limiter(), transport=wire)
        url = "http://cwcwx.hbue.edu.cn/zhifu/PayMain.aspx?prePayId=synthetic"
        deadline = Deadline(10)
        async with transport.client() as client:
            await transport.prepare(url, deadline, client=client, step="E02_prepare")
            assert bad_stream.closed
            assert pool.invalidated == [leases[0]]
            assert len(backends[1].targets) == 1
            response = await transport.request(
                client, "POST", url, deadline, step="E02", data={"__VIEWSTATE": "v"},
            )
        assert response.status_code == 200 and response.text == "ok"
        assert len(backends[1].targets) == 1
        assert b"POST /zhifu/PayMain.aspx?prePayId=synthetic HTTP/1.1" in bytes(good_stream.written)
        assert b"connection: close" in bytes(good_stream.written).lower()

    asyncio.run(run())


@pytest.mark.parametrize(("incoming", "options", "expected_code", "expected_exc"), [
    (b"", {"stall": True}, ErrorCode.SCHOOL_TIMEOUT, "ConnectTimeout"),
    (b"\x05\x02", {}, ErrorCode.SCHOOL_UNAVAILABLE, "ProxyError"),
])
def test_payment_flow_prepare_double_failure_returns_failed_and_logs_safely(
    monkeypatch, incoming, options, expected_code, expected_exc,
):
    async def run():
        owner, order, req_id = new_id(), new_id(), new_id()
        command = SimpleNamespace(
            owner_user_id=owner, order_id=order, request_id=req_id, step="E01",
        )
        row = {"state": "active", "flow_step": "E02"}
        reserve_form = AsyncMock()
        failed = AsyncMock(return_value="failed")
        leases = [
            ProxyLease("socks5://8.8.8.8:1080", 1, 100),
            ProxyLease("socks5://1.1.1.1:1080", 2, 100),
        ]

        class Pool:
            def __init__(self):
                self.index, self.invalidated = 0, []

            async def get(self, deadline):
                return leases[min(self.index, len(leases) - 1)]

            async def invalidate(self, lease):
                self.invalidated.append(lease)
                self.index += 1

        sentinel_exc = "SENSITIVE_EXC_DETAIL_999"

        class SensitiveStream(ScriptedStream):
            async def read(self, max_bytes, timeout=None):
                if self.stall:
                    raise httpcore.ReadTimeout(sentinel_exc)
                return await super().read(max_bytes, timeout=timeout)

        streams = [SensitiveStream(incoming, **options), SensitiveStream(incoming, **options)]
        pool = Pool()
        wire = RotatingProxyTransport(
            {"http": pool},
            factory=lambda **kw: Socks5Transport(
                kw["proxy"], limits=kw.get("limits"), backend=ScriptedBackend(streams.pop(0)),
            ),
        )
        state = SimpleNamespace(
            database=None,
            school_store=Limiter(),
            school_credentials=SimpleNamespace(crypto=None),
            payment_transport=PaymentTransport(Limiter(), transport=wire),
            side_effect_policy=SimpleNamespace(payment_form_writes=True),
        )
        flow = PaymentFlow(state)
        flow.ledger = SimpleNamespace(
            get=AsyncMock(return_value={"state": "confirmed"}),
            proof=AsyncMock(),
            payload=lambda order_row: {
                "pay_url": (
                    "http://cwcwx.hbue.edu.cn/zhifu/payAccept.aspx"
                    "?prePayId=SENSITIVE_PREPAY_123"
                ),
                "prepay_id": "SENSITIVE_PREPAY_123",
            },
        )
        flow.sessions = SimpleNamespace(
            claim=AsyncMock(return_value="lease-1"),
            get=AsyncMock(return_value=row),
            cookies=lambda r: [{
                "name": "ASP.NET_SessionId",
                "value": "SENSITIVE_COOKIE_456",
                "domain": "cwcwx.hbue.edu.cn",
                "path": "/",
            }],
            payload=lambda r: {
                "hidden": {"__VIEWSTATE": "v"},
                "referer": (
                    "http://cwcwx.hbue.edu.cn/zhifu/payAccept.aspx"
                    "?prePayId=SENSITIVE_PREPAY_123"
                ),
            },
            reserve_form=reserve_form,
            failed=failed,
            release=AsyncMock(),
        )

        buf = io.StringIO()
        handler = logging.StreamHandler(buf)
        handler.setFormatter(SafeFormatter())
        monkeypatch.setattr(logger, "handlers", [handler])
        monkeypatch.setattr(logger, "level", logging.INFO)
        logger.setLevel(logging.INFO)

        result = await flow.run(command, principal=object())
        assert result == {"qr_status": "failed", "error_code": expected_code}
        reserve_form.assert_not_awaited()
        failed.assert_awaited_once()
        assert pool.invalidated == leases

        raw_log = buf.getvalue()
        for sensitive in (
            "SENSITIVE_PREPAY_123",
            "SENSITIVE_COOKIE_456",
            sentinel_exc,
            "8.8.8.8",
            "1.1.1.1",
            "cwcwx.hbue.edu.cn",
            "PayMain.aspx",
        ):
            assert sensitive not in raw_log
        records = [json.loads(line) for line in raw_log.splitlines()]
        transport_logs = [item for item in records if item["event"] == "payment_transport_failed"]
        flow_logs = [item for item in records if item["event"] == "payment_flow_failed"]
        assert len(transport_logs) == 1 and len(flow_logs) == 1
        assert transport_logs[0]["service"] == "school_adapter"
        assert transport_logs[0]["domain"] == "school_adapter"
        assert transport_logs[0]["route"] == "E02_prepare"
        assert transport_logs[0]["request_id"] == str(req_id)
        assert transport_logs[0]["error_code"] == str(expected_code)
        assert transport_logs[0]["exception_type"] == expected_exc
        assert transport_logs[0]["duration_ms"] >= 0
        assert flow_logs[0]["route"] == "E02_prepare"
        assert flow_logs[0]["request_id"] == str(req_id)
        assert flow_logs[0]["error_code"] == str(expected_code)
        assert flow_logs[0]["status"] == "failed"
        assert flow_logs[0]["duration_ms"] >= 0

    asyncio.run(run())


def test_payment_flow_e04_sends_referer_and_qr_url_matches_case_insensitively():
    base = "http://cwcwx.hbue.edu.cn/zhifu/PayMain.aspx?prePayId=synthetic"
    assert qr_url('<img src="makeqrcode.aspx?data=wx%3A%2F%2Fa">', base).endswith(
        "MakeQRCode.aspx?data=wx%3A%2F%2Fa"
    )
    assert qr_url('<img src="MAKEQRCODE.ASPX?data=wx%3A%2F%2Fb">', base).endswith(
        "MakeQRCode.aspx?data=wx%3A%2F%2Fb"
    )

    async def run():
        owner, order, req_id = new_id(), new_id(), new_id()
        command = SimpleNamespace(
            owner_user_id=owner, order_id=order, request_id=req_id, step="E01",
        )
        png_buf = io.BytesIO()
        Image.new("RGB", (64, 64)).save(png_buf, format="PNG")
        png_bytes = png_buf.getvalue()
        requests = []

        def handler(request):
            requests.append(request)
            path = request.url.path.lower()
            if path == "/zhifu/payaccept.aspx":
                return httpx.Response(
                    200, text='<input type="hidden" name="__VIEWSTATE" value="s1">',
                )
            if path == "/zhifu/paymain.aspx" and len(requests) == 2:
                return httpx.Response(
                    200, text='<input type="hidden" name="__VIEWSTATE" value="s2">',
                )
            if path == "/zhifu/paymain.aspx":
                return httpx.Response(
                    200, text='<img src="makeqrcode.aspx?data=wx%3A%2F%2Fpay">',
                )
            return httpx.Response(200, content=png_bytes, headers={"Content-Type": "image/png"})

        current = {"state": "active", "flow_step": "E01", "fields": {}}
        saved = []

        async def save(cmd, lease, step, fields, cookies, *, image=None):
            saved.append((step, dict(fields), image is not None))
            current["fields"] = dict(fields)
            current["flow_step"] = {"E01": "E02", "E02": "E03", "E03": "E04", "E04": "ready"}[step]

        state = SimpleNamespace(
            database=None,
            school_store=Limiter(),
            school_credentials=SimpleNamespace(crypto=None),
            payment_transport=PaymentTransport(Limiter(), transport=httpx.MockTransport(handler)),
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
            get=AsyncMock(side_effect=lambda *_: dict(current)),
            cookies=lambda r: [],
            payload=lambda r: dict(current["fields"]),
            reserve_form=AsyncMock(return_value=True),
            save=AsyncMock(side_effect=save),
            failed=AsyncMock(return_value="failed"),
            release=AsyncMock(),
        )
        result = await flow.run(command, principal=object())
        assert result == {"qr_status": "ready", "error_code": None}
        assert requests[0].extensions["school_proxy_min_ttl"] == 25
        e03_saved = next(fields for step, fields, _ in saved if step == "E03")
        assert e03_saved["referer"] == base
        assert e03_saved["qr_url"].endswith("MakeQRCode.aspx?data=wx%3A%2F%2Fpay")
        assert requests[3].url.path == "/zhifu/MakeQRCode.aspx"
        assert requests[3].headers["referer"] == base

    asyncio.run(run())
