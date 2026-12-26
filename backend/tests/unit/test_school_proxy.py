import asyncio

import httpx
import pytest

from services.common.errors import ErrorCode
from services.common.http import ApiError
from services.school_adapter.infrastructure.proxy import (
    PUBLISH,
    RELEASE,
    ProxyPool,
    ProxySettings,
)
from services.school_adapter.infrastructure.transport import Deadline


class Clock:
    def __init__(self):
        self.now = 1_700_000_000.0

    def __call__(self):
        return self.now


class FakeStore:
    def __init__(self, clock):
        self.clock, self.values, self.published_ttls = clock, {}, []

    def read(self, key):
        value = self.values.get(key)
        if value and value[1] <= self.clock():
            del self.values[key]
            return None
        return value[0] if value else None

    async def call(self, method, *args, **kwargs):
        if method == "get":
            return self.read(args[0])
        if method == "set":
            key, value = args
            if kwargs.get("nx") and self.read(key):
                return False
            self.values[key] = (value, self.clock() + kwargs["ex"])
            return True
        script, _, *parts = args
        if script == RELEASE:
            key, expected = parts
            if self.read(key) == expected:
                del self.values[key]
                return 1
            return 0
        assert script == PUBLISH
        lock_key, lease_key, token, value, ttl_ms = parts
        if self.read(lock_key) != token:
            return 0
        self.published_ttls.append(ttl_ms)
        self.values[lease_key] = (value, self.clock() + ttl_ms / 1000)
        return 1


SETTINGS = ProxySettings(
    "https://api3.ydaili.cn/tools/BMeasureApi.ashx?orderId=synthetic-order"
    "&action=BEAPI&number=9&format=txt&type=3",
    "synthetic-secret",
)


@pytest.mark.parametrize(("scheme", "proxy_type", "proxy_scheme", "endpoint", "query"), [
    (
        "http", "3", "socks5", "MeasureApi.ashx",
        "orderId=synthetic-order&action=EAPI&number=9&format=txt&type=2"
        "&jsonMeta=0&extra=first&extra=second&secret=old",
    ),
    (
        "https", "2", "http", "BMeasureApi.ashx",
        "orderId=synthetic-order&action=BEAPI&number=9&format=txt&type=1"
        "&jsonMeta=0&extra=first&extra=second",
    ),
    ("https", "2", "http", "MeasureApi.ashx", "orderId=synthetic-order"),
])
def test_shared_fetch_preserves_parameters_and_expires_from_request_start(
    scheme, proxy_type, proxy_scheme, endpoint, query,
):
    async def run():
        clock, calls = Clock(), []
        store = FakeStore(clock)

        async def provider(request):
            calls.append(clock())
            assert request.method == "GET"
            assert all(value == 5 for value in request.extensions["timeout"].values())
            assert request.url.path == f"/tools/{endpoint}"
            params = request.url.params
            assert params.get_list("type") == [proxy_type]
            assert params.get_list("secret") == [SETTINGS.secret]
            expected = httpx.QueryParams(query).remove("type").remove("secret")
            assert params.remove("type").remove("secret").multi_items() == expected.multi_items()
            await asyncio.sleep(0.02)
            clock.now += 4
            return httpx.Response(200, json={
                "status": "success", "data": [{"ip": "8.8.8.8", "port": 8080}],
            })

        transport = httpx.MockTransport(provider)
        settings = ProxySettings(
            f"https://api3.ydaili.cn/tools/{endpoint}?{query}",
            SETTINGS.secret,
        )
        pools = [
            ProxyPool(store, settings, scheme=scheme, transport=transport, clock=clock)
            for _ in range(4)
        ]
        leases = await asyncio.gather(*(pool.get(Deadline(10)) for pool in pools))
        assert len(calls) == 1
        assert all(lease == leases[0] for lease in leases)
        lease = leases[0]
        assert lease.url == f"{proxy_scheme}://8.8.8.8:8080"
        assert lease.acquired_at == calls[0]
        assert lease.expires_at == calls[0] + 60
        assert store.published_ttls == [56_000]
        assert store.values[pools[0].lease_key][1] == lease.expires_at
        assert await pools[0].get(Deadline(10)) == lease
        clock.now = lease.expires_at
        assert (await pools[0].get(Deadline(10))).acquired_at == lease.expires_at
        assert len(calls) == 2

    asyncio.run(run())


@pytest.mark.parametrize(("expiry", "lifetime"), [
    ("2023-11-15 06:13:50", 30),
    ("2023-11-15 06:15:20", 120),
    ("2023-11-14T22:15:20+00:00", 120),
])
def test_supplier_expiry_controls_lease_and_ttl(expiry, lifetime):
    async def run():
        clock, calls = Clock(), []
        store = FakeStore(clock)

        def provider(request):
            item = {"ip": "8.8.8.8", "port": 8080}
            if not calls:
                item["expire_time"] = expiry
            calls.append(clock())
            clock.now += 4
            return httpx.Response(200, json={"status": "success", "data": [item]})

        pool = ProxyPool(
            store, SETTINGS, scheme="https", transport=httpx.MockTransport(provider), clock=clock,
        )
        lease = await pool.get(Deadline(1))
        assert lease.expires_at == calls[0] + lifetime
        assert store.published_ttls == [(lifetime - 4) * 1000]
        assert store.values[pool.lease_key][1] == lease.expires_at
        assert await pool.get(Deadline(1)) == lease
        clock.now = lease.expires_at
        assert (await pool.get(Deadline(1))).acquired_at == lease.expires_at
        assert len(calls) == 2

    asyncio.run(run())


@pytest.mark.parametrize("expiry", [None, ""])
def test_empty_supplier_expiry_falls_back_to_60_seconds(expiry):
    async def run():
        clock = Clock()
        store = FakeStore(clock)
        transport = httpx.MockTransport(lambda request: httpx.Response(200, json={
            "status": "success",
            "data": [{"ip": "8.8.8.8", "port": 8080, "expire_time": expiry}],
        }))
        pool = ProxyPool(store, SETTINGS, scheme="https", transport=transport, clock=clock)
        lease = await pool.get(Deadline(1))
        assert lease.expires_at == lease.acquired_at + 60

    asyncio.run(run())


def test_invalidation_compares_complete_lease_even_when_address_is_reused():
    async def run():
        clock = Clock()
        store = FakeStore(clock)
        transport = httpx.MockTransport(lambda request: httpx.Response(200, json={
            "status": "success", "data": [{"ip": "8.8.8.8", "port": 8080}],
        }))
        pool = ProxyPool(store, SETTINGS, scheme="https", transport=transport, clock=clock)
        old = await pool.get(Deadline(1))
        await pool.invalidate(old)
        new = await pool.get(Deadline(1))
        assert old.url == new.url and old != new
        await pool.invalidate(old)
        assert await pool.get(Deadline(1)) == new
        await pool.invalidate(new)
        assert store.read(pool.lease_key) is None

    asyncio.run(run())


@pytest.mark.parametrize("response", [
    httpx.Response(503),
    httpx.Response(302, headers={"location": "https://example.invalid/"}),
    httpx.Response(200, text="synthetic-response"),
    httpx.Response(200, json={"status": "error", "data": []}),
    httpx.Response(200, json={"status": "success", "data": []}),
    httpx.Response(200, json={"status": "success", "data": [{"ip": "127.0.0.1", "port": 80}]}),
    httpx.Response(200, json={"status": "success", "data": [{"ip": "8.8.8.8", "port": "80"}]}),
    httpx.Response(200, json={"status": "success", "data": [
        {"ip": "8.8.8.8", "port": 8080, "expire_time": "2023-11-15 06:13:19"},
    ]}),
    httpx.Response(200, json={"status": "success", "data": [
        {"ip": "8.8.8.8", "port": 8080, "expire_time": "invalid-expiry"},
    ]}),
    httpx.Response(200, json={"status": "success", "data": [
        {"ip": "8.8.8.8", "port": 8080, "expire_time": 123},
    ]}),
    httpx.ConnectError("synthetic-secret synthetic-response"),
])
def test_supplier_failure_is_retryable_and_does_not_expose_request_or_response(response):
    async def run():
        clock = Clock()
        store = FakeStore(clock)
        def provider(request):
            if isinstance(response, Exception):
                raise response
            return response

        pool = ProxyPool(
            store, SETTINGS, scheme="https", transport=httpx.MockTransport(provider), clock=clock,
        )
        with pytest.raises(ApiError) as caught:
            await pool.get(Deadline(1))
        assert (caught.value.status, caught.value.code, caught.value.retryable) == (
            503, ErrorCode.DEPENDENCY_UNAVAILABLE, True,
        )
        assert "synthetic-secret" not in str(caught.value)
        assert "synthetic-response" not in str(caught.value)
        assert store.read(pool.lock_key) is None
        assert store.read(pool.lease_key) is None
        assert store.values[pool.failure_key] == ("1", clock() + 5)

    asyncio.run(run())


def test_caller_deadline_cancels_fetch_and_releases_lock():
    async def run():
        clock = Clock()
        store = FakeStore(clock)

        async def provider(request):
            await asyncio.sleep(1)

        pool = ProxyPool(
            store, SETTINGS, scheme="https", transport=httpx.MockTransport(provider), clock=clock,
        )
        with pytest.raises(ApiError) as caught:
            await pool.get(Deadline(0.03))
        assert caught.value.status == 503 and caught.value.retryable
        assert store.read(pool.lock_key) is None

    asyncio.run(run())


def test_expired_fetch_lock_cannot_publish_stale_lease():
    async def run():
        clock = Clock()
        store = FakeStore(clock)

        async def provider(request):
            clock.now += 9
            return httpx.Response(200, json={
                "status": "success", "data": [{"ip": "8.8.8.8", "port": 8080}],
            })

        pool = ProxyPool(
            store, SETTINGS, scheme="https", transport=httpx.MockTransport(provider), clock=clock,
        )
        with pytest.raises(ApiError) as caught:
            await pool.get(Deadline(1))
        assert caught.value.status == 503 and caught.value.retryable
        assert store.read(pool.lease_key) is None

    asyncio.run(run())


def test_settings_hide_values_and_reject_invalid_configuration(monkeypatch):
    monkeypatch.setenv("ELECT_SCHOOL_PROXY_API_URL", SETTINGS.api_url)
    monkeypatch.setenv("ELECT_SCHOOL_PROXY_SECRET", SETTINGS.secret)
    settings = ProxySettings.from_env()
    assert settings == SETTINGS
    assert SETTINGS.api_url not in repr(settings)
    assert SETTINGS.secret not in repr(settings)
    monkeypatch.setenv("ELECT_SCHOOL_PROXY_API_URL", "https://synthetic:password@example.com")
    with pytest.raises(ApiError) as caught:
        ProxySettings.from_env()
    assert caught.value.status == 503 and caught.value.retryable
    assert "password" not in str(caught.value)


def test_min_ttl_refreshes_expiring_lease_and_avoids_short_lifetime_loop():
    async def run():
        clock, calls = Clock(), []
        store = FakeStore(clock)

        def provider(request):
            calls.append(clock())
            return httpx.Response(200, json={
                "status": "success",
                "data": [{"ip": "8.8.8.8", "port": 8080 + len(calls)}],
            })

        pool = ProxyPool(
            store, SETTINGS, scheme="http", transport=httpx.MockTransport(provider), clock=clock,
        )
        first = await pool.get(Deadline(5), min_ttl=20)
        assert len(calls) == 1 and first.expires_at == first.acquired_at + 60
        clock.now = first.acquired_at + 39
        assert await pool.get(Deadline(5), min_ttl=20) == first
        assert len(calls) == 1
        clock.now = first.acquired_at + 40
        refreshed = await pool.get(Deadline(5), min_ttl=20)
        assert len(calls) == 2 and refreshed != first
        assert refreshed.acquired_at == first.acquired_at + 40
        assert await pool.get(Deadline(5)) == refreshed

        # 供应商返回短寿命租约（总寿命 10 秒）时，门槛按 lifetime*0.5 封顶且刷新后直接返回不死循环。
        short_clock, short_calls = Clock(), []
        short_store = FakeStore(short_clock)

        def short_provider(request):
            short_calls.append(short_clock())
            # 1_700_000_000 -> 2023-11-15 06:13:20+08:00，加 10 秒。
            offset = int(short_clock() - 1_700_000_000)
            sec = 20 + offset + 10
            minute, sec = divmod(sec, 60)
            short_clock.now += 2
            return httpx.Response(200, json={
                "status": "success",
                "data": [{
                    "ip": "1.1.1.1",
                    "port": 9000 + len(short_calls),
                    "expire_time": f"2023-11-15 06:{13 + minute:02d}:{sec:02d}",
                }],
            })

        short_pool = ProxyPool(
            short_store, SETTINGS, scheme="http",
            transport=httpx.MockTransport(short_provider), clock=short_clock,
        )
        lease = await short_pool.get(Deadline(5), min_ttl=20)
        assert len(short_calls) == 1
        assert lease.expires_at - lease.acquired_at == 10
        # 刚提取剩余 8 秒 > threshold(5 秒)，继续复用缓存。
        assert await short_pool.get(Deadline(5), min_ttl=20) == lease
        assert len(short_calls) == 1
        # 剩余恰好 5 秒 <= threshold(5 秒)，仅刷新一次并直接返回，不死循环。
        short_clock.now = lease.expires_at - 5
        renewed = await short_pool.get(Deadline(5), min_ttl=20)
        assert len(short_calls) == 2 and renewed != lease

    asyncio.run(run())
