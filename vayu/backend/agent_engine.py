"""Agent task engine: state tracking, ask-first policy, real document creation, and action log.

Uses Python standard library only (zero extra pip packages) so PyInstaller stays lean.
"""

from datetime import datetime
import json
from pathlib import Path
import time
from typing import Any, Dict, List, Optional
import xml.sax.saxutils as xml_esc
import zipfile

from security import DATA_DIR, safe_resolve_path

ACTION_LOG_PATH = DATA_DIR / "logs" / "actions.jsonl"
ACTION_LOG_PATH.parent.mkdir(parents=True, exist_ok=True)

PRIVATE_CONTENT_TOOLS = {"read_text_file", "list_directory", "list_downloads", "list_desktop"}
SEND_OR_POST_ACTIONS = {"send_email", "send_message", "post_update", "share_file", "reply_message"}
FREE_ACTIONS = {"open_app", "close_app", "focus_window", "create_document", "search_web", "take_screenshot", "set_volume", "set_brightness"}


class AgentTaskState:
    def __init__(self) -> None:
        self.active: bool = False
        self.goal: str = ""
        self.steps_done: List[str] = []
        self.next_step: str = ""
        self.started_at: float = 0.0
        self.cancelled: bool = False

    def start(self, goal: str, next_step: str = "") -> None:
        self.active = True
        self.goal = goal
        self.steps_done = []
        self.next_step = next_step
        self.started_at = time.time()
        self.cancelled = False

    def record_step(self, step: str, next_step: str = "") -> None:
        self.steps_done.append(step)
        self.next_step = next_step

    def stop(self) -> None:
        self.cancelled = True
        self.active = False
        self.next_step = ""

    def finish(self) -> None:
        self.active = False
        self.next_step = ""

    def snapshot(self) -> Dict[str, Any]:
        return {
            "active": self.active,
            "goal": self.goal,
            "steps_done": self.steps_done[-12:],
            "next_step": self.next_step,
            "elapsed_sec": round(time.time() - self.started_at, 1) if self.active and self.started_at else 0,
        }


def log_agent_action(tool: str, status: str, summary: str, app_name: str = "") -> None:
    try:
        entry = {
            "ts": datetime.utcnow().isoformat(timespec="seconds") + "Z",
            "date": time.strftime("%Y-%m-%d"),
            "tool": tool,
            "status": status,
            "app": app_name,
            "summary": str(summary)[:220],
        }
        with ACTION_LOG_PATH.open("a", encoding="utf-8") as f:
            f.write(json.dumps(entry, ensure_ascii=False) + "\n")
    except Exception:
        pass


def get_today_summary() -> Dict[str, Any]:
    today = time.strftime("%Y-%m-%d")
    items: List[Dict[str, Any]] = []
    if ACTION_LOG_PATH.exists():
        for line in ACTION_LOG_PATH.read_text(encoding="utf-8", errors="replace").splitlines()[-400:]:
            try:
                obj = json.loads(line)
                if obj.get("date") == today:
                    items.append(obj)
            except Exception:
                continue
    ok_count = sum(1 for x in items if x.get("status") == "ok")
    err_count = sum(1 for x in items if x.get("status") == "error")
    return {
        "date": today,
        "total": len(items),
        "ok": ok_count,
        "errors": err_count,
        "recent": items[-25:],
        "summary_hinglish": (
            f"Aaj maine {len(items)} actions kiye ({ok_count} successful, {err_count} errors)."
            if items
            else "Aaj abhi tak koi action log nahi hua."
        ),
    }


def requires_ask_first(tool_name: str, settings: Dict[str, Any]) -> Optional[str]:
    if tool_name in PRIVATE_CONTENT_TOOLS and settings.get("ask_first_private", True):
        return f"Private content access ({tool_name}) — padhne ya dekhne se pehle permission chahiye."
    if tool_name in SEND_OR_POST_ACTIONS and settings.get("ask_first_send", True):
        return f"External send/post ({tool_name}) — bhejne se pehle draft confirm karna zaroori hai."
    return None


def _write_minimal_docx(target: Path, title: str, body: str) -> None:
    esc_title = xml_esc.escape(title)
    paras = [f'<w:p><w:r><w:rPr><w:b/><w:sz w:val="32"/></w:rPr><w:t>{esc_title}</w:t></w:r></w:p>']
    for line in body.splitlines() or [""]:
        paras.append(f'<w:p><w:r><w:t xml:space="preserve">{xml_esc.escape(line)}</w:t></w:r></w:p>')
    doc_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
        f'<w:body>{"".join(paras)}<w:sectPr/></w:body></w:document>'
    )
    content_types = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="xml" ContentType="application/xml"/>'
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
        '</Types>'
    )
    rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
        '</Relationships>'
    )
    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", content_types)
        zf.writestr("_rels/.rels", rels)
        zf.writestr("word/document.xml", doc_xml)


def _write_minimal_xlsx(target: Path, title: str, body: str) -> None:
    rows_data = [[title]] + [line.split(",") for line in body.splitlines() if line.strip()]
    row_xml = []
    for r_idx, cols in enumerate(rows_data, start=1):
        cells = []
        for c_idx, val in enumerate(cols[:26]):
            col_letter = chr(ord("A") + c_idx)
            cells.append(f'<c r="{col_letter}{r_idx}" t="inlineStr"><is><t>{xml_esc.escape(val.strip())}</t></is></c>')
        row_xml.append(f'<row r="{r_idx}">{"".join(cells)}</row>')
    sheet_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
        f'<sheetData>{"".join(row_xml)}</sheetData></worksheet>'
    )
    wb_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
        '<sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>'
    )
    wb_rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>'
        '</Relationships>'
    )
    rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
        '</Relationships>'
    )
    content_types = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="xml" ContentType="application/xml"/>'
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
        '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
        '</Types>'
    )
    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", content_types)
        zf.writestr("_rels/.rels", rels)
        zf.writestr("xl/workbook.xml", wb_xml)
        zf.writestr("xl/_rels/workbook.xml.rels", wb_rels)
        zf.writestr("xl/worksheets/sheet1.xml", sheet_xml)


def _write_minimal_pptx(target: Path, title: str, body: str) -> None:
    lines = [title] + [ln.strip() for ln in body.splitlines() if ln.strip()][:8]
    tx_xml = "".join(
        f'<a:p><a:r><a:rPr lang="en-US" sz="{2800 if i == 0 else 1800}" b="{1 if i == 0 else 0}"/>'
        f'<a:t>{xml_esc.escape(ln)}</a:t></a:r></a:p>'
        for i, ln in enumerate(lines)
    )
    slide_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
        'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">'
        '<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>'
        '<p:grpSpPr/><p:sp><p:nvSpPr><p:cNvPr id="2" name="TextBox"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>'
        '<p:spPr><a:xfrm><a:off x="685800" y="685800"/><a:ext cx="7772400" cy="4572000"/></a:xfrm>'
        '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>'
        f'<p:txBody><a:bodyPr/><a:lstStyle/>{tx_xml}</p:txBody></p:sp></p:spTree></p:cSld></p:sld>'
    )
    pres_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" '
        'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">'
        '<p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst>'
        '<p:sldSz cx="9144000" cy="6858000" type="screen4x3"/></p:presentation>'
    )
    pres_rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>'
        '</Relationships>'
    )
    rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>'
        '</Relationships>'
    )
    content_types = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="xml" ContentType="application/xml"/>'
        '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>'
        '<Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>'
        '</Types>'
    )
    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", content_types)
        zf.writestr("_rels/.rels", rels)
        zf.writestr("ppt/presentation.xml", pres_xml)
        zf.writestr("ppt/_rels/presentation.xml.rels", pres_rels)
        zf.writestr("ppt/slides/slide1.xml", slide_xml)


def _write_minimal_pdf(target: Path, title: str, body: str) -> None:
    def pdf_esc(s: str) -> str:
        return s.encode("latin-1", "replace").decode("latin-1").replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")

    lines = [title, ""] + body.splitlines()[:40]
    stream_lines = ["BT", "/F1 12 Tf", "50 750 Td", "16 TL"]
    for ln in lines:
        stream_lines.append(f"({pdf_esc(ln[:90])}) Tj T*")
    stream_lines.append("ET")
    stream = "\n".join(stream_lines).encode("latin-1")

    objs = [
        b"1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n",
        b"2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n",
        b"3 0 obj << /Type /Page /Parent 2 0 R /Resources << /Font << /F1 4 0 R >> >> /MediaBox [0 0 612 792] /Contents 5 0 R >> endobj\n",
        b"4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n",
        f"5 0 obj << /Length {len(stream)} >> stream\n".encode("ascii") + stream + b"\nendstream endobj\n",
    ]
    out = bytearray(b"%PDF-1.4\n")
    offsets = [0]
    for o in objs:
        offsets.append(len(out))
        out.extend(o)
    xref = len(out)
    out.extend(f"xref\n0 {len(offsets)}\n0000000000 65535 f \n".encode("ascii"))
    for off in offsets[1:]:
        out.extend(f"{off:010d} 00000 n \n".encode("ascii"))
    out.extend(f"trailer << /Size {len(offsets)} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode("ascii"))
    target.write_bytes(bytes(out))


def create_real_document(folder: str, filename: str, fmt: str, title: str, content: str) -> Path:
    base_dir = safe_resolve_path(folder)
    base_dir.mkdir(parents=True, exist_ok=True)
    ext = fmt.lower().lstrip(".")
    if ext not in ("docx", "xlsx", "pptx", "pdf"):
        raise ValueError("Supported formats: docx, xlsx, pptx, pdf")
    safe_name = Path(filename).stem or "document"
    target = base_dir / f"{safe_name}.{ext}"
    if ext == "docx":
        _write_minimal_docx(target, title, content)
    elif ext == "xlsx":
        _write_minimal_xlsx(target, title, content)
    elif ext == "pptx":
        _write_minimal_pptx(target, title, content)
    else:
        _write_minimal_pdf(target, title, content)
    return target
