"""Restore a Zhixu backup to a disposable directory and check its contents locally."""
import argparse
import hashlib
import json
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import zipfile
from contextlib import closing
from pathlib import Path


def require(condition, message):
    if not condition:
        raise ValueError(message)


def check_media(file, mime, suffix):
    if mime == "application/pdf" or suffix == ".pdf":
        # Render every page locally, using a small raster to bound disk use.
        from PIL import Image
        with tempfile.TemporaryDirectory(dir=file.parent) as tmp:
            def poppler(*args):
                return subprocess.run(args, capture_output=True, check=True, timeout=120,
                                      creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            info = poppler("pdfinfo", str(file)).stdout
            pages = re.search(rb"(?m)^Pages:\s+(\d+)\s*$", info)
            require(pages and int(pages[1]) > 0, "无法读取 PDF 页数")
            poppler("pdftoppm", "-scale-to", "320", "-png", str(file), str(Path(tmp) / "page"))
            previews = list(Path(tmp).glob("page-*.png"))
            require(len(previews) == int(pages[1]), "PDF 页面渲染不完整")
            for page in previews:
                with Image.open(page) as img:
                    img.load()
            return "pdf", len(previews)
    if mime.startswith("image/") or suffix in {".jpg", ".jpeg", ".png", ".gif", ".webp", ".avif", ".heic", ".heif"}:
        from PIL import Image
        with Image.open(file) as img:
            for frame in range(getattr(img, "n_frames", 1)):
                img.seek(frame)
                img.load()
        return "image", 0
    if suffix in {".xlsx", ".docx"}:
        main = "xl/workbook.xml" if suffix == ".xlsx" else "word/document.xml"
        with zipfile.ZipFile(file) as office:
            require(main in office.namelist() and office.testzip() is None, "Office 文档结构不完整")
        return "office", 0
    return "other", 0


def verify(archive):
    with tempfile.TemporaryDirectory(prefix="zhixu-backup-drill-") as tmp:
        root = Path(tmp)
        (root / "attachments").mkdir()
        seen = set()
        with zipfile.ZipFile(archive) as bundle:
            for entry in bundle.infolist():
                name = entry.filename
                if name == "attachments/" and entry.is_dir():
                    continue
                require(name == "app.sqlite" or re.fullmatch(r"attachments/[0-9a-fA-F-]{36}\.bin", name),
                        "备份中有非预期路径")
                require(name.lower() not in seen, "ZIP 中存在重名文件")
                seen.add(name.lower())
                with bundle.open(entry) as src, (root / name).open("xb") as dst:
                    shutil.copyfileobj(src, dst)  # Full read also checks ZIP CRC.
        require("app.sqlite" in seen, "备份缺少数据库")
        report = dict(backup=archive.name, tasks=0, attachments=0, pdf=0, pdfPages=0,
                      image=0, office=0, other=0)
        uri = (root / "app.sqlite").as_uri() + "?mode=ro&immutable=1"
        with closing(sqlite3.connect(uri, uri=True)) as db:
            db.execute("PRAGMA trusted_schema=OFF")
            require(db.execute("PRAGMA integrity_check").fetchall() == [("ok",)], "SQLite 完整性检查失败")
            require(not db.execute("PRAGMA foreign_key_check").fetchone(), "SQLite 外键检查失败")
            for entity_id, data in db.execute("SELECT entity_id, data_json FROM entities WHERE entity_type='task' AND deleted_at IS NULL"):
                require(json.loads(data)["id"] == entity_id, "任务内容与记录不一致")
                report["tasks"] += 1
            for name, size, digest, mime, original in db.execute(
                    "SELECT stored_name, size, sha256, content_type, original_name FROM attachments"):
                require(re.fullmatch(r"[0-9a-fA-F-]{36}\.bin", name), "附件存储路径无效")
                file = root / "attachments" / name
                require(file.is_file(), f"附件缺失：{name}")
                with file.open("rb") as src:
                    require(file.stat().st_size == size and hashlib.file_digest(src, "sha256").hexdigest() == digest,
                            f"附件大小或 SHA-256 不匹配：{name}")
                kind, pages = check_media(file, mime.lower(), Path(original).suffix.lower())
                report["attachments"] += 1
                report[kind] += 1
                report["pdfPages"] += pages
        report["unreferencedFiles"] = len(seen) - 1 - report["attachments"]
        return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path, nargs="?", help="ZIP path; defaults to the newest backup in data/backups")
    args = parser.parse_args()
    try:
        backups = Path(__file__).resolve().parents[1] / "data" / "backups"
        archive = args.archive or max(backups.glob("my-checklist-*.zip"), default=None)
        require(archive is not None, "没有找到备份 ZIP")
        print(json.dumps({"ok": True, **verify(archive)}, ensure_ascii=False))
    except Exception as error:
        print(f"恢复演练未通过：{error}", file=sys.stderr)
        sys.exit(1)
