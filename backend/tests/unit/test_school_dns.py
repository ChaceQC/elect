import asyncio
from contextlib import nullcontext
from types import SimpleNamespace
from unittest.mock import patch

import httpx
import pytest

from services.school_adapter.infrastructure.payment_transport import PaymentTransport
from services.school_adapter.infrastructure.transport import Deadline, SchoolTransport


@pytest.mark.parametrize(
    ("kind", "url"),
    [
        (SchoolTransport, "https://rz.hbue.edu.cn/authserver/login"),
        (PaymentTransport, "http://cwcwx.hbue.edu.cn/zhifu/payAccept.aspx?prePayId=synthetic"),
    ],
)
@patch("socket.getaddrinfo")
@patch.object(httpx.AsyncHTTPTransport, "handle_async_request")
def test_direct_request_leaves_hostname_resolution_to_httpx(send, getaddrinfo, kind, url):
    async def run():
        transport = kind(SimpleNamespace(global_slot=lambda deadline, **kwargs: nullcontext()))
        send.return_value = httpx.Response(200, headers={"set-cookie": "test=synthetic; Path=/"})
        async with transport.client() as client:
            await transport.request(client, "GET", url, Deadline(2))
            assert next(iter(client.cookies.jar)).domain == httpx.URL(url).host

    asyncio.run(run())
    getaddrinfo.assert_not_called()
    send.assert_awaited_once()
    request = send.await_args.args[0]
    assert request.url == httpx.URL(url)
    assert request.headers["host"] == request.url.host
