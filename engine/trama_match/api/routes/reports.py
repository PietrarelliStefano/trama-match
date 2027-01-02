"""Reports on the analysed team (phase 5): documents, Claude's summary, PDF and preview."""

from __future__ import annotations

import re
import secrets
from typing import Any
from urllib.parse import quote

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.responses import FileResponse, Response

from ... import claude, report_pdf, reports as report_files
from ..context import Context
from ..models import ClipNoteIn, PdfIn, SummaryIn


def register(app: FastAPI, ctx: Context) -> None:
    settings = ctx.settings
    reports = ctx.reports

    @app.get("/api/reports")
    def list_reports() -> list[dict[str, Any]]:
        return reports.list()

    @app.post("/api/reports", status_code=201)
    def create_report(body: dict[str, Any]) -> dict[str, Any]:
        return reports.save(None, body)

    def _report(report_id: str) -> dict[str, Any]:
        try:
            return reports.get(report_id)
        except KeyError as exc:
            raise HTTPException(404, "Report non trovato") from exc

    @app.get("/api/reports/{report_id}")
    def get_report(report_id: str) -> dict[str, Any]:
        return _report(report_id)

    @app.put("/api/reports/{report_id}")
    def put_report(report_id: str, body: dict[str, Any]) -> dict[str, Any]:
        _report(report_id)
        return reports.save(report_id, body)

    @app.delete("/api/reports/{report_id}", status_code=204)
    def delete_report(report_id: str) -> None:
        try:
            reports.delete(report_id)
        except KeyError as exc:
            raise HTTPException(404, "Report non trovato") from exc

    # -- key moments (F10b): their pictures sit next to report.json ------------------------------

    @app.put("/api/reports/{report_id}/files/{name}", status_code=204)
    async def put_report_file(report_id: str, name: str, request: Request) -> None:
        _report(report_id)
        if not report_files.MOMENT_FILE.fullmatch(name):
            raise HTTPException(422, "Nome di immagine non ammesso")
        data = b""
        async for chunk in request.stream():
            data += chunk
            if len(data) > report_files.MAX_FILE_BYTES:
                raise HTTPException(422, "Immagine troppo grande (al massimo 4 MB)")
        try:
            reports.put_file(report_id, name, data)
        except report_files.ReportFileError as exc:
            raise HTTPException(422, str(exc)) from exc

    @app.get("/api/reports/{report_id}/files/{name}")
    def get_report_file(report_id: str, name: str) -> FileResponse:
        try:
            path = reports.file_path(report_id, name)
        except KeyError as exc:
            raise HTTPException(404, "Immagine non trovata") from exc
        if not path.is_file():
            raise HTTPException(404, "Immagine non trovata")
        return FileResponse(path, media_type="image/jpeg", headers={"Cache-Control": "no-store"})

    @app.post("/api/reports/{report_id}/moments", status_code=201)
    def add_report_moment(report_id: str, body: dict[str, Any]) -> dict[str, Any]:
        _report(report_id)
        try:
            return reports.add_moment(report_id, body)
        except report_files.ReportFileError as exc:
            # A picture sent for a moment that does not go in is not left behind.
            mid = body.get("id") if isinstance(body.get("id"), str) else ""
            if report_files.MOMENT_ID.fullmatch(mid) and all(m["id"] != mid for m in reports.get(report_id)["moments"]):
                for kind in ("fermo", "campo"):
                    reports.drop_file(report_id, f"moment-{mid}-{kind}.jpg")
            raise HTTPException(422, str(exc)) from exc

    # -- clips of a montage (R2): explanations written in the report or in the Montaggio ----------

    @app.put("/api/reports/{report_id}/clip-notes")
    def put_clip_note(report_id: str, body: ClipNoteIn) -> dict[str, Any]:
        _report(report_id)
        try:
            return reports.set_clip_note(report_id, body.key, body.explanation, body.lesson)
        except report_files.ReportFileError as exc:
            raise HTTPException(422, str(exc)) from exc

    @app.delete("/api/reports/{report_id}/clips/{key}")
    def remove_report_clip(report_id: str, key: str) -> dict[str, Any]:
        _report(report_id)
        try:
            return reports.remove_clip(report_id, key)
        except KeyError as exc:
            raise HTTPException(404, "Clip non trovata") from exc

    @app.delete("/api/reports/{report_id}/moments/{moment_id}")
    def remove_report_moment(report_id: str, moment_id: str) -> dict[str, Any]:
        _report(report_id)
        try:
            return reports.remove_moment(report_id, moment_id)
        except KeyError as exc:
            raise HTTPException(404, "Momento non trovato") from exc

    def _blocks(report_id: str, blocks: list[dict[str, Any]]) -> list[dict[str, Any]]:
        try:
            return report_files.resolve_files(blocks, reports.folder(report_id))
        except report_files.ReportFileError as exc:
            raise HTTPException(422, str(exc)) from exc

    @app.post("/api/reports/{report_id}/summary")
    def report_summary(report_id: str, body: SummaryIn) -> dict[str, Any]:
        _report(report_id)
        unknown = [b for b in body.only or [] if b not in claude.SECTIONS]
        if unknown:
            raise HTTPException(422, f"Blocco del report sconosciuto: {unknown[0]}")
        try:
            return claude.summarize(settings.home, body.facts, only=body.only)
        except claude.ClaudeError as exc:
            raise HTTPException(502, str(exc)) from exc

    @app.post("/api/reports/{report_id}/pdf")
    def report_pdf_export(report_id: str, body: PdfIn) -> FileResponse:
        _report(report_id)
        try:
            result = report_pdf.build_pdf(_blocks(report_id, body.blocks), reports.pdf_path(report_id), body.title, body.footer,
                                          max_pages=body.max_pages)
        except report_pdf.PdfError as exc:
            raise HTTPException(422, str(exc)) from exc
        except Exception as exc:  # noqa: BLE001 - anything else from ReportLab: still a clear answer, not a 500
            detail = str(exc).strip() or type(exc).__name__
            raise HTTPException(422, f"PDF non creato: {detail}") from exc
        name = re.sub(r"[^\w.\- ]+", "_", body.file_name) or "report.pdf"
        headers = {}
        if result.warning:
            # Headers are ASCII: the Italian text goes URL-encoded (decodeURIComponent in the interface).
            headers["X-Trama-Warning"] = quote(result.warning, safe="")
            headers["Access-Control-Expose-Headers"] = "X-Trama-Warning"
        return FileResponse(result.path, media_type="application/pdf", filename=name, headers=headers)

    @app.post("/api/reports/{report_id}/preview")
    def report_preview(report_id: str, body: PdfIn) -> dict[str, Any]:
        """Builds the PDF behind the preview: page count and where the blocks with a "ref" were drawn."""
        _report(report_id)
        if not report_pdf.can_render():
            raise HTTPException(501, "Anteprima a pagine non disponibile: manca la libreria pypdfium2")
        try:
            result = report_pdf.build_pdf(_blocks(report_id, body.blocks), reports.preview_path(report_id), body.title, body.footer)
        except report_pdf.PdfError as exc:
            raise HTTPException(422, str(exc)) from exc
        except Exception as exc:  # noqa: BLE001 - as the export
            raise HTTPException(422, f"PDF non creato: {str(exc).strip() or type(exc).__name__}") from exc
        return {"pages": result.pages, "marks": result.marks, "version": secrets.token_hex(4)}

    @app.get("/api/reports/{report_id}/preview/{page}")
    def report_preview_page(report_id: str, page: int, width: int = Query(default=1240, ge=200, le=2400)) -> Response:
        """A page of the preview PDF as a PNG."""
        _report(report_id)
        try:
            png = report_pdf.render_page(reports.preview_path(report_id), page, width)
        except (KeyError, FileNotFoundError) as exc:
            raise HTTPException(404, "Pagina non trovata") from exc
        except report_pdf.PdfPreviewUnavailable as exc:
            raise HTTPException(501, str(exc)) from exc
        except Exception as exc:  # noqa: BLE001 - a PDF being replaced, a broken file
            raise HTTPException(422, f"Pagina non disegnata: {str(exc).strip() or type(exc).__name__}") from exc
        return Response(png, media_type="image/png", headers={"Cache-Control": "no-store"})
