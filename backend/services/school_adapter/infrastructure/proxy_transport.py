"""学校请求逐跳按目标协议选择代理。只读请求至多换一次出口，写入不重放。"""

import httpx

from .socks5 import Socks5Transport

PROXY_ERRORS = (httpx.ProxyError, httpx.ConnectError, httpx.ConnectTimeout)


def _default_factory(**kwargs):
    if httpx.URL(kwargs["proxy"]).scheme == "socks5":
        return Socks5Transport(kwargs["proxy"], limits=kwargs.get("limits"))
    return httpx.AsyncHTTPTransport(**kwargs)


class RotatingProxyTransport(httpx.AsyncBaseTransport):
    def __init__(self, pools, *, factory=_default_factory):
        self.pools, self.factory, self.transports = pools, factory, {}

    async def handle_async_request(self, request):
        scheme = request.url.scheme
        pool = self.pools[scheme]
        deadline = request.extensions["school_deadline"]
        retry = (
            request.method in {"GET", "HEAD"}
            and request.extensions.get("school_proxy_retry", False)
            and not deadline.proxy_retry_used
        )
        for attempt in range(2 if retry else 1):
            lease = await pool.get(deadline)
            key = scheme, lease.url, lease.acquired_at
            if key not in self.transports:
                self.transports[key] = self.factory(
                    proxy=lease.url, trust_env=False, retries=0,
                    limits=httpx.Limits(max_connections=5, max_keepalive_connections=2),
                )
            transport = self.transports[key]
            try:
                response = await transport.handle_async_request(request)
            except PROXY_ERRORS:
                await pool.invalidate(lease)
                if not retry or attempt:
                    raise
                deadline.proxy_retry_used = True
                continue
            if response.status_code == 407:
                await pool.invalidate(lease)
                if retry and not attempt:
                    await response.aclose()
                    deadline.proxy_retry_used = True
                    continue
            return response

    async def aclose(self):
        for transport in self.transports.values():
            await transport.aclose()
