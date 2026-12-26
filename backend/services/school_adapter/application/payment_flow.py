"""按持久阶段继续 E01–E04，未知 E02/E03 永远不重新提交。"""

import time
from urllib.parse import urljoin, urlsplit

from services.common.errors import ErrorCode
from services.common.http import ApiError
from services.common.logging import log

from ..infrastructure.payment_ledger import PaymentLedger
from ..infrastructure.payment_protocol import form_fields, hidden_fields, image_bytes, qr_url
from ..infrastructure.payment_sessions import PaymentSessions
from ..infrastructure.payment_transport import PaymentTransport
from ..infrastructure.protocol import dump_cookies
from ..infrastructure.transport import Deadline


class PaymentFlow:
    def __init__(self, state):
        self.state, self.ledger, self.sessions = state, PaymentLedger(state), PaymentSessions(state)
        self.transport = getattr(state, "payment_transport", None) or PaymentTransport(
            state.school_store, proxy_pool=getattr(state, "school_proxy_pool", None)
        )

    async def _request(
        self, client, method, url, deadline, *, step, request_id, min_ttl=0, **kwargs
    ):
        if isinstance(self.transport, PaymentTransport):
            return await self.transport.request(
                client,
                method,
                url,
                deadline,
                step=step,
                request_id=request_id,
                min_ttl=min_ttl,
                **kwargs,
            )
        return await self.transport.request(client, method, url, deadline, **kwargs)

    async def _prepare(self, url, deadline, *, client, step, request_id):
        if not hasattr(self.transport, "prepare"):
            return
        if isinstance(self.transport, PaymentTransport):
            await self.transport.prepare(
                url, deadline, client=client, step=step, request_id=request_id
            )
        else:
            await self.transport.prepare(url, deadline)

    async def run(self, command, principal):
        order = await self.ledger.get(command.owner_user_id, command.order_id)
        if order["state"] != "confirmed":
            return {"qr_status": "unknown", "error_code": "ORDER_NOT_CONFIRMED"}
        await self.ledger.proof(command, principal)
        lease = await self.sessions.claim(command.owner_user_id, command.order_id)
        if not lease:
            return {"qr_status": "generating", "error_code": None}
        started = time.monotonic()
        progress = {"step": getattr(command, "step", "flow")}
        try:
            return await self.advance(command, principal, order, lease, progress=progress)
        except ApiError as error:
            status = await self.sessions.failed(command, lease)
            request_id = getattr(command, "request_id", None)
            log(
                "payment_flow_failed",
                service="school_adapter",
                domain="school_adapter",
                route=progress["step"],
                request_id=str(request_id) if request_id else None,
                error_code=str(error.code),
                status=status,
                duration_ms=round((time.monotonic() - started) * 1000),
            )
            return {"qr_status": status, "error_code": error.code}
        finally:
            await self.sessions.release(command.order_id, lease)

    async def advance(self, command, principal, order, lease, *, progress=None):
        deadline = Deadline(80)
        request_id = getattr(command, "request_id", None)
        row = await self.sessions.get(command.owner_user_id, command.order_id)
        if progress is not None and row and row.get("flow_step"):
            progress["step"] = row["flow_step"]
        if row["state"] == "unknown":
            return {"qr_status": "unknown", "error_code": "PAYMENT_FORM_UNKNOWN"}
        if command.step == "E04" and row["flow_step"] == "ready":
            from services.common.sql import execute

            async with self.sessions.engine.begin() as conn:
                await self.sessions.lock(conn, command, lease)
                await execute(
                    conn,
                    "UPDATE payment_sessions SET flow_step='E04' WHERE order_id=:id",
                    id=command.order_id.bytes,
                )
            row = await self.sessions.get(command.owner_user_id, command.order_id)
        payload = self.ledger.payload(order)
        url = payload["pay_url"]
        origin = urlsplit(url).hostname
        async with self.transport.client() as client:
            for cookie in self.sessions.cookies(row):
                if cookie["domain"].lstrip(".") != origin:
                    raise ApiError(
                        502, ErrorCode.SCHOOL_PROTOCOL_CHANGED, "支付 Cookie 范围不受支持"
                    )
                client.cookies.set(
                    cookie["name"], cookie["value"], domain=cookie["domain"], path=cookie["path"]
                )
            while row["flow_step"] != "ready":
                step, fields = row["flow_step"], self.sessions.payload(row)
                if progress is not None:
                    progress["step"] = step
                if step == "E01":
                    response = await self._request(
                        client,
                        "GET",
                        url,
                        deadline,
                        step="E01",
                        request_id=request_id,
                        min_ttl=25,
                    )
                    fields = {"hidden": hidden_fields(response.text), "referer": str(response.url)}
                elif step in {"E02", "E03"}:
                    if not self.state.side_effect_policy.payment_form_writes:
                        raise ApiError(403, ErrorCode.PAYMENT_UNAVAILABLE, "学校支付表单暂未开放")
                    main = urljoin(
                        fields.get("referer") or url,
                        "PayMain.aspx?prePayId=" + payload["prepay_id"],
                    )
                    if progress is not None:
                        progress["step"] = f"{step}_prepare"
                    await self._prepare(
                        main,
                        deadline,
                        client=client,
                        step=f"{step}_prepare",
                        request_id=request_id,
                    )
                    if progress is not None:
                        progress["step"] = step
                    if not await self.sessions.reserve_form(command, principal, order, lease, step):
                        # 上次 dispatch 后崩溃也走此分支；绝不从 E01 重建并重发。
                        return {"qr_status": "unknown", "error_code": "PAYMENT_FORM_UNKNOWN"}
                    response = await self._request(
                        client,
                        "POST",
                        main,
                        deadline,
                        step=step,
                        request_id=request_id,
                        data=form_fields(fields["hidden"], step),
                        headers={
                            "Referer": fields["referer"],
                            "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
                        },
                    )
                    fields = (
                        {"hidden": hidden_fields(response.text), "referer": str(response.url)}
                        if step == "E02"
                        else {
                            "qr_url": qr_url(response.text, str(response.url)),
                            "referer": str(response.url),
                        }
                    )
                else:
                    extra = (
                        {"headers": {"Referer": fields["referer"]}} if fields.get("referer") else {}
                    )
                    response = await self._request(
                        client,
                        "GET",
                        fields["qr_url"],
                        deadline,
                        step=step,
                        request_id=request_id,
                        **extra,
                    )
                picture = image_bytes(response.content) if step == "E04" else None
                await self.sessions.save(
                    command, lease, step, fields, dump_cookies(client), image=picture
                )
                row = await self.sessions.get(command.owner_user_id, command.order_id)
        return {"qr_status": "ready", "error_code": None}
