"""Распознавание накладной: цифры под штрих-кодом + код EXPO (личный код клиента).

Логика:
1. Декодируем штрих-коды (zxing-cpp, любой угол поворота).
2. Определяем углы наклона накладных по штрих-кодам, поворачиваем фото
   и прогоняем OCR (RapidOCR) для каждого угла.
3. Из OCR берём (a) длинные числа - для сверки/запасного варианта,
   (b) коды вида EXPO208 / EXPO1435 (3 или 4 цифры после EXPO).
4. Каждому номеру подбираем ближайший EXPO (по расстоянию на фото).
"""
import sys
import re
import math
import difflib
from dataclasses import dataclass, asdict, field
from typing import Optional

import cv2
import numpy as np
import zxingcpp
from PIL import Image, ImageOps
from rapidocr_onnxruntime import RapidOCR

MAX_SIDE = 1800
_ocr = None


def get_ocr() -> RapidOCR:
    global _ocr
    if _ocr is None:
        _ocr = RapidOCR()
    return _ocr


# Код клиента: EXPO + номер клиента (1-4 цифры). Примеры: EXPO208 -> 208, EXPO1435 -> 1435, EXPO06 -> 06 (клиент 6).
# EXPO на наклейке пишется всегда, но букву O распознавание (и сами клиенты) часто пишут нулём:
# EXP006 = EXPO + 06. Поэтому первый O/0 после EXP всегда считается частью префикса (?>...)
# и не может стать цифрой кода. Если O не прочиталась совсем (EXP208), тоже принимаем.
# Цифры, похожие на буквы (O, I, L, Б), исправляем ниже. Текст перед поиском переводится в верхний регистр.
# Больше 4 цифр подряд — это не код EXPO.
_D = r"[0-9OОILБ]"
# конец кода: не цифра, либо сразу приклеенный телефон (китайский 1XXXXXXXXXX или казахстанский 87/77...),
# как на наклейках J&T: «砂EXP00615147091119» = EXPO06 + телефон 15147091119
_END = r"(?:(?!" + _D + r")|(?=(?:1[3-9]\d{9}|\+?[78]7\d{9})(?!\d)))"
# Префикс EXPO с поправкой на нечёткую печать и ошибки распознавания. Каждая буква может прочитаться
# похожей латинской или русской буквой:
#   E: E F B Е З Ё     X: X K Х Ж Y     P: P R Р     O: O 0 D Q C С О Ө
# Между буквами допускаются пробелы, точки, дефисы. Одна буква может потеряться (XPO, EPO, EXO),
# но тогда O обязательна и перед кодом не должно стоять другой буквы (REPO12 — не код). Вокруг могут быть приклеены китайские иероглифы — это не мешает.
# После префикса обязательно 1-4 цифры, поэтому обычный текст (EXPRESS, BOX и т. п.) не подходит.
_SEP = r"[\s.·,\-_]*"
_E, _X, _P, _O = r"[EFBЕЗЁ]", r"[XKХЖY]", r"[PRР]", r"[OО0DQCСӨ]"
_PRE = (r"(?:" + _E + _SEP + _X + _SEP + _P + _SEP + r"(?>(?:" + _O + _SEP + r")?)"   # EXP / EXPO
        r"|(?<![A-ZА-Я])" + _X + _SEP + _P + _SEP + _O + _SEP +                                        # XPO (без E)
        r"|(?<![A-ZА-Я])" + _E + _SEP + _P + _SEP + _O + _SEP +                                        # EPO (без X)
        r"|(?<![A-ZА-Я])" + _E + _SEP + _X + _SEP + _O + _SEP + r")")                                  # EXO (без P)
EXPO_RE = re.compile(r"(?P<pre>" + _PRE + r")(" + _D + r"{1,4})" + _END)
# точное написание: если на фото есть такой код, неточные совпадения не берём
EXACT_PRE_RE = re.compile(r"^EXP[OО0]?$")
CODE_DIGITS = (1, 2, 3, 4)
TAIL_ZERO = "DQCСОӨO"   # похожие на 0 буквы сразу после кода

# Телефон получателя: 8 7XX XXX XX XX, +7 7XX... или 7XX... без 8. Приводим к виду 87XXXXXXXXX.
# Бывает и без 8: 7019512878 / 7771234567 (10 цифр, начинается на 70-78).
PHONE_RE = re.compile(r"(?<!\d)(?:8|\+?7)?(7[0-8]\d{8})(?!\d)")
DIGIT_FIX_PHONE = str.maketrans({"O": "0", "o": "0", "О": "0", "I": "1", "l": "1"})
PHONE_MAX_DIST = 400   # пикселей от кода EXPO: дальше - это уже чужой телефон
DIGIT_FIX = str.maketrans({"O": "0", "О": "0", "I": "1", "L": "1", "Б": "6"})


@dataclass
class Row:
    barcode: str = ""          # поле 1: номер под штрих-кодом
    expo_raw: str = ""         # как прочитано, например EXPO1435
    expo_code: str = ""        # поле 2: 1-4 цифры после EXPO (личный код клиента)
    phone: str = ""            # телефон получателя 87XXXXXXXXX (рядом с кодом EXPO)
    phone_reads: int = 0       # сколько раз телефон прочитан одинаково
    source: str = ""           # откуда номер: barcode+ocr / barcode / ocr
    status: str = ""           # ok / check
    note: str = ""


def load_image(data: bytes) -> np.ndarray:
    import io
    img = Image.open(io.BytesIO(data))
    img = ImageOps.exif_transpose(img).convert("RGB")
    w, h = img.size
    scale = MAX_SIDE / max(w, h)
    if scale < 1:
        img = img.resize((int(w * scale), int(h * scale)), Image.LANCZOS)
    return cv2.cvtColor(np.array(img), cv2.COLOR_RGB2BGR)


K5_RE = re.compile(r"['\"]K5['\"]\s*:\s*['\"]([A-Za-z0-9-]+)['\"]")


def _qr_track(text):
    """QR-код SF Express: MMM={'K1':'020RD',…,'K5':'SF1577367442075',…} — трек-код лежит в поле K5."""
    m = K5_RE.search(text or "")
    return m.group(1).upper() if m else text


def _barcodes(img):
    out = []
    for r in zxingcpp.read_barcodes(img, try_rotate=True, try_downscale=True, try_invert=False):
        p = r.position
        pts = [(p.top_left.x, p.top_left.y), (p.top_right.x, p.top_right.y),
               (p.bottom_right.x, p.bottom_right.y), (p.bottom_left.x, p.bottom_left.y)]
        cx = sum(x for x, _ in pts) / 4
        cy = sum(y for _, y in pts) / 4
        ang = math.degrees(math.atan2(pts[1][1] - pts[0][1], pts[1][0] - pts[0][0]))
        out.append({"text": _qr_track(r.text), "format": str(r.format), "center": (cx, cy), "angle": ang,
                    "width": math.hypot(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1])})
    return out


def _norm_angle(a: float) -> float:
    """Привести угол к (-90, 90] с шагом 5 градусов."""
    a = ((a + 90) % 180) - 90
    return round(a / 5) * 5


def _rotate(img, angle):
    """Повернуть так, чтобы линия под углом `angle` стала горизонтальной.
    Возвращает (img_rot, M_inv) - матрицу обратного преобразования точек."""
    h, w = img.shape[:2]
    c = (w / 2, h / 2)
    M = cv2.getRotationMatrix2D(c, angle, 1.0)
    cos, sin = abs(M[0, 0]), abs(M[0, 1])
    nw, nh = int(h * sin + w * cos), int(h * cos + w * sin)
    M[0, 2] += nw / 2 - c[0]
    M[1, 2] += nh / 2 - c[1]
    rot = cv2.warpAffine(img, M, (nw, nh), flags=cv2.INTER_CUBIC,
                         borderMode=cv2.BORDER_REPLICATE)
    Minv = cv2.invertAffineTransform(M)
    return rot, Minv


def _ocr_raw(img):
    res, _ = get_ocr()(img)
    return res or []


def _map_back(pt, Minv):
    if Minv is None:
        return pt
    x, y = (Minv @ np.array([pt[0], pt[1], 1.0])).tolist()
    return (x, y)


def _dominant_angles(res, max_n=2):
    """Углы текстовых строк (по рамкам детектора), сгруппированные по 10 градусов."""
    bins = {}
    total = 0.0
    for box, text, conf in res:
        p = np.array(box, dtype=float)
        e1, e2 = p[1] - p[0], p[3] - p[0]
        e = e1 if np.linalg.norm(e1) >= np.linalg.norm(e2) else e2
        length = float(np.linalg.norm(e))
        if length < 25:
            continue
        a = math.degrees(math.atan2(e[1], e[0]))
        a = ((a + 90) % 180) - 90
        k = round(a / 10) * 10
        bins[k] = bins.get(k, 0) + length
        total += length
    cands = sorted(bins.items(), key=lambda kv: -kv[1])
    out = []
    for k, w in cands:
        if abs(k) >= 80:      # вертикальные подписи по краям игнорируем
            continue
        if w >= 0.25 * total or not out:
            out.append(k)
        if len(out) >= max_n:
            break
    return out or [0]


def _digits(s: str) -> str:
    return re.sub(r"\D", "", s)


def _dist(a, b):
    return math.hypot(a[0] - b[0], a[1] - b[1])


def _similar(a: str, b: str) -> bool:
    if a == b:
        return True
    # обрезанное чтение того же номера (штрих-код или строка прочитаны не с начала): 469428750036 ⊂ 777469428750036
    short, long_ = sorted((a, b), key=len)
    if len(short) >= 8 and short in long_:
        return True
    if abs(len(a) - len(b)) > 2:
        return False
    return difflib.SequenceMatcher(None, a, b).ratio() >= 0.82


NUM_LINE_RE = re.compile(r"^[0-9\s\-]+$")
TRACK_LINE_RE = re.compile(r"^(JT|YT|SF|ZT|YD|TT|JD|DPK|KYE)(\d+)$")


MAX_UPSCALED = 2400   # увеличенная копия для мелкого текста — не больше этой стороны (память на сервере 2 ГБ)


def _safe_ocr(img):
    """Один проход OCR. Сбой одного прохода (например, не хватило памяти) не роняет всё распознавание."""
    try:
        return _ocr_raw(img)
    except Exception as e:  # noqa: BLE001
        print("OCR pass failed:", repr(e), img.shape, file=sys.stderr, flush=True)
        return []


def _add_lines(lines, res, k, Minv):
    for box, text, conf in res:
        c = (sum(p[0] for p in box) / 4 / k, sum(p[1] for p in box) / 4 / k)
        lines.append({"text": text, "conf": float(conf), "center": _map_back(c, Minv)})



def _add_barcodes(bcs, img, Minv):
    # штрих-коды: на повёрнутом (выпрямленном) изображении читаются лучше
    variants = [(img, 1.0)]
    k = min(1.5, MAX_UPSCALED / max(img.shape[:2]))
    if k >= 1.2:
        variants.append((cv2.resize(img, None, fx=k, fy=k, interpolation=cv2.INTER_CUBIC), k))
    for v, k in variants:
        try:
            found = _barcodes(v)
        except Exception as e:  # noqa: BLE001
            print("barcode pass failed:", repr(e), file=sys.stderr, flush=True)
            continue
        for b in found:
            cx, cy = b["center"]
            b["center"] = _map_back((cx / k, cy / k), Minv)
            b["width"] /= k
            bcs.append(b)


def _complete(out):
    """Есть строка, где надёжно найдены штрих-код и код EXPO. Телефона на наклейке может и не быть
    (бывает только маска ******1119) — приёмка идёт по коду, поэтому ради телефона полный разбор не запускаем."""
    return any(r["source"] == "barcode" and r["expo_code"] and r["status"] == "ok" for r in out["rows"])


TRACK_RE = re.compile(r"[A-Z0-9-]{10,30}")


def _is_track(text):
    """Трек-код, а не ссылка из рекламного QR-кода (в ней тоже бывает много цифр)."""
    t = text.strip().upper()
    return bool(TRACK_RE.fullmatch(t)) and len(_digits(t)) >= 10


# Где на наклейке стоит строка с кодом EXPO. Посчитано по сохранённым фото приёмки (декабрь 2026).
# Система координат привязана к штрих-коду: начало в его центре, ось u вдоль него, v вниз, единица — его ширина.
# Строка таблицы: вес, среднее (u, v, длина строки), разброс (u, v, длина строки).
EXPO_PLACE = np.array([
    (0.098, 0.274, 0.704, 0.091, 0.097, 0.189, 0.112),
    (0.037, -0.268, 0.096, 0.409, 0.291, 0.67, 0.35),
    (0.093, -0.453, -0.388, 1.483, 0.092, 0.067, 0.16),
    (0.673, -0.015, 0.678, 0.786, 0.108, 0.109, 0.158),
    (0.099, -0.222, 0.694, 0.551, 0.096, 0.182, 0.222),
])
NEAR_LINES = 10      # сколько соседних с кодом строк читать в поисках телефона
SWEEP = (15, -15, 30, -30)    # штрих-код под наклоном часто читается только на выпрямленном фото


def _sweep_barcodes(bcs, img):
    """Ищем штрих-код на повёрнутых копиях: один поворот во много раз дешевле прохода OCR."""
    for a in SWEEP:
        rot, Minv = _rotate(img, a)
        try:
            found = [b for b in _barcodes(rot) if _is_track(b["text"])]
        except Exception as e:  # noqa: BLE001
            print("barcode sweep failed:", repr(e), file=sys.stderr, flush=True)
            continue
        for b in found:
            b["center"] = _map_back(b["center"], Minv)
            b["angle"] += a
            bcs.append(b)
        if found:
            return


def _main_barcode(bcs):
    """Штрих-код трека, от которого отсчитываем место строк. Линейный надёжнее: QR стоит где угодно."""
    tr = [b for b in bcs if _is_track(b["text"])]
    return max(tr, key=lambda b: ("QR" not in b["format"].upper(), b["width"]), default=None)


def _has_code(text):
    return any(EXACT_PRE_RE.match(re.sub(r"[\s.·,\-_]", "", m.group("pre")))
               and int(re.sub(r"\D", "", m.group(2).translate(DIGIT_FIX)) or 0)
               for m in EXPO_RE.finditer(text.upper().replace(" ", "")))


def _has_phone(text):
    return bool(PHONE_RE.search(re.sub(r"[\s\-()]", "", text).translate(DIGIT_FIX_PHONE)))


class _Page:
    """Фото, на котором строки уже найдены, но ещё не прочитаны. Чтение — 80% времени распознавания,
    поэтому читаем по одной строке, начиная с самых вероятных, и только сколько нужно."""

    def __init__(self, img, k=1.0, Minv=None):
        self.todo, self.lines, self.boxes = [], [], []
        try:
            o = get_ocr()
            small, rh, rw = o.preprocess(img)
            boxes, _ = o.auto_text_det(small)
            if boxes is None:
                return
            self.crops = o.get_crop_img_list(small, boxes)
            for b in boxes:
                self.boxes.append([_map_back((x * rw / k, y * rh / k), Minv) for x, y in b])
            self.todo = list(range(len(self.boxes)))
        except Exception as e:  # noqa: BLE001
            print("OCR pass failed:", repr(e), img.shape, file=sys.stderr, flush=True)

    def center(self, i):
        return (sum(p[0] for p in self.boxes[i]) / 4, sum(p[1] for p in self.boxes[i]) / 4)

    def order(self, bar):
        """Сначала строки, стоящие там, где на наклейках обычно напечатан код EXPO."""
        a = math.radians(bar["angle"])
        ca, sa, w = math.cos(a), math.sin(a), max(bar["width"], 1.0)

        def score(i):
            (cx, cy), p = self.center(i), self.boxes[i]
            dx, dy = cx - bar["center"][0], cy - bar["center"][1]
            q = np.array([(dx * ca + dy * sa) / w, (dy * ca - dx * sa) / w, _dist(p[0], p[1]) / w])
            z = (q - EXPO_PLACE[:, 1:4]) / EXPO_PLACE[:, 4:7]
            return float((EXPO_PLACE[:, 0] * np.exp(-0.5 * (z * z).sum(1)) / EXPO_PLACE[:, 4:7].prod(1)).sum())

        s = {i: score(i) for i in self.todo}
        self.todo.sort(key=lambda i: -s[i])

    def read(self, i):
        """Прочитать строку i. Возвращает текст ("" — не прочиталась)."""
        self.todo.remove(i)
        try:
            o = get_ocr()
            crop, _, _ = o.text_cls([self.crops[i]])
            res, _ = o.text_rec(crop, False)
            text, conf = res[0][0], float(res[0][1])
        except Exception as e:  # noqa: BLE001
            print("OCR line failed:", repr(e), file=sys.stderr, flush=True)
            return ""
        if conf < o.text_score:
            return ""
        self.lines.append({"text": text, "conf": conf, "center": self.center(i)})
        return text

    def read_until_code(self):
        """Читать по порядку, пока не найдётся код EXPO, затем соседние строки — ради телефона."""
        for i in list(self.todo):
            text = self.read(i)
            if not _has_code(text):
                continue
            c = self.center(i)
            if not any(_has_phone(ln["text"]) and _dist(ln["center"], c) <= PHONE_MAX_DIST for ln in self.lines):
                near = sorted((j for j in self.todo if _dist(self.center(j), c) <= PHONE_MAX_DIST),
                              key=lambda j: _dist(self.center(j), c))
                for j in near[:NEAR_LINES]:
                    if _has_phone(self.read(j)):
                        break
            return True
        return False

    def read_all(self):
        for i in list(self.todo):
            self.read(i)


def process(data: bytes) -> dict:
    img = load_image(data)

    # 1) штрих-код: сотые доли секунды, а даёт трек-код, наклон наклейки и место строки с кодом EXPO
    bcs = []
    _add_barcodes(bcs, img, None)
    if not _main_barcode(bcs):
        _sweep_barcodes(bcs, img)
    page0, angles = None, [0]
    if not _main_barcode(bcs):
        # не прочитался: выпрямляем фото по наклону строк текста и ищем ещё раз, тоже без чтения текста
        page0 = _Page(img)
        angles += [a for a in _dominant_angles([(p, "", 1.0) for p in page0.boxes]) if a]
        tries = [a + da for a in (angles[1:] or [0]) for da in (0, 5, -5, 10, -10)]
        for a in dict.fromkeys(tries + [10, -10, 20, -20]):
            if a and not _main_barcode(bcs):
                _add_barcodes(bcs, *_rotate(img, a))
    bar = _main_barcode(bcs)
    one = len({b["text"].strip() for b in bcs if _is_track(b["text"])}) == 1

    def turned(angle):
        angle = (angle + 180) % 360 - 180
        return (img, None) if abs(angle) < 3 else _rotate(img, angle)

    # 2) штрих-код прочитан: читаем строки по вероятности и останавливаемся на коде клиента
    if bar:
        rot, Minv = turned(bar["angle"])
        page = _Page(rot, 1.0, Minv)
        page.order(bar)
        if one:
            page.read_until_code()      # не нашёлся — к этому моменту прочитано всё
        else:
            page.read_all()             # на фото несколько посылок: нужны все коды
        lines = page.lines
        out = _analyze(lines, bcs, [0])
        if _complete(out):
            out["debug"]["early"] = "code"
            return out
        # запасные проходы: исходное фото, если поворачивали, и увеличенная копия для мелкого текста
        k = min(2.0, MAX_UPSCALED / max(rot.shape[:2]))
        for name in ("plain", "up"):
            if name == "plain":
                if Minv is None:
                    continue
                page = page0 or _Page(img)
            else:
                if k < 1.2:
                    continue
                page = _Page(cv2.resize(rot, None, fx=k, fy=k, interpolation=cv2.INTER_CUBIC), k, Minv)
            page.order(bar)
            page.read_until_code()
            lines += page.lines
            out = _analyze(lines, bcs, [0])
            if _complete(out):
                out["debug"]["early"] = name
                return out
        return out

    # 3) штрих-код не прочитан: номер берём из текста, поэтому читаем всё и по нескольку раз —
    #    одинаковые прочтения подтверждают друг друга (один раз цифра легко читается неверно)
    page0.read_all()
    lines = page0.lines
    if len(angles) > 1 and abs(angles[1]) < 10:
        angles = [0]
    rots = [(img, None)]
    for a in angles[1:]:
        rots.append(_rotate(img, a))
        page = _Page(rots[-1][0], 1.0, rots[-1][1])
        page.read_all()
        lines += page.lines
    for rot, Minv in rots[1:] + rots[:1]:
        k = min(2.0, MAX_UPSCALED / max(rot.shape[:2]))
        if k >= 1.3:
            page = _Page(cv2.resize(rot, None, fx=k, fy=k, interpolation=cv2.INTER_CUBIC), k, Minv)
            page.read_all()
            lines += page.lines
    if not lines and not bcs:
        raise RuntimeError("распознавание не дало результата")
    out = _analyze(lines, bcs, angles)
    out["debug"]["early"] = "text"
    return out


def _phone_like(d):
    """Цифры похожи на телефон (китайский 1[3-9]XXXXXXXXX или казахстанский 87/77…), возможно с 1–2 лишними
    цифрами от звёздочек и иероглифов рядом: такой номер — не трек-код."""
    return len(d) <= 14 and bool(re.search(r"1[3-9]\d{9}$|^1[3-9]\d{9}|[78]7\d{9}", d))


def _analyze(lines, bcs, angles) -> dict:
    # --- EXPO-коды ---
    exps = []
    for ln in lines:
        txt = ln["text"].upper().replace(" ", "")
        for m in EXPO_RE.finditer(txt):
            digits = m.group(2).translate(DIGIT_FIX)
            if not digits.isdigit() or len(digits) not in CODE_DIGITS or int(digits) == 0:
                continue
            # сразу за цифрами буква: последний 0 мелкого шрифта часто читается как D/Q/C («EXPO173D库房» = EXPO1730),
            # а другая буква значит, что код прочитан ненадёжно — такую строку бот не примет сам, без проверки
            nxt, nxt2 = txt[m.end():m.end() + 1], txt[m.end() + 1:m.end() + 2]
            unsure = False
            if nxt and nxt in TAIL_ZERO and len(digits) < 4 and not ("A" <= nxt2 <= "Z" or nxt2.isdigit()):
                digits += "0"
                unsure = True
            elif nxt and ("A" <= nxt <= "Z" or "А" <= nxt <= "Я"):
                unsure = True
            raw = "EXPO" + digits
            exact = bool(EXACT_PRE_RE.match(re.sub(r"[\s.·,\-_]", "", m.group("pre"))))
            exps.append({"raw": raw, "code": digits, "center": ln["center"], "conf": ln["conf"], "exact": exact, "unsure": unsure})
    if any(e["exact"] for e in exps):
        exps = [e for e in exps if e["exact"]]
    uniq = []
    for e in exps:
        if not any(e["raw"] == u["raw"] and _dist(e["center"], u["center"]) < 150 for u in uniq):
            uniq.append(e)
    exps = uniq

    # --- кандидаты номеров из OCR: строка только из цифр/пробелов ---
    cands = []
    for ln in lines:
        t = ln["text"].strip()
        if NUM_LINE_RE.match(t):
            d = _digits(t)
            if 12 <= len(d) <= 20 and not _phone_like(d):
                cands.append({"value": d, "center": ln["center"], "src": "ocr"})
        else:
            # трек с буквами в начале (JT…, YT…, SF…), напечатанный под штрих-кодом: если штрих-код не читается
            # (перечёркнут маркером, смят), берём его из текста вместе с буквами
            m = TRACK_LINE_RE.match(t.upper().replace(" ", ""))
            if m and 10 <= len(m.group(2)) <= 18 and not _phone_like(m.group(2)):
                cands.append({"value": m.group(1) + m.group(2), "center": ln["center"], "src": "ocr"})
    # штрих-коды как кандидаты (приоритетные)
    for b in bcs:
        v = b["text"].strip()
        if len(_digits(v)) >= 10 and _is_track(v):
            cands.append({"value": v, "center": b["center"], "src": "barcode"})

    # --- группировка похожих значений (один номер напечатан несколько раз) ---
    groups = []
    for c in cands:
        for g in groups:
            if _similar(_digits(c["value"]), _digits(g[0]["value"])) or \
               any(_similar(_digits(c["value"]), _digits(x["value"])) for x in g):
                g.append(c)
                break
        else:
            groups.append([c])

    numbers = []
    for g in groups:
        bar = [x for x in g if x["src"] == "barcode"]
        cnt = {}
        for x in g:
            cnt[x["value"]] = cnt.get(x["value"], 0) + 1
        if bar:
            value = max((x["value"] for x in bar), key=lambda v: cnt[v])
            src = "barcode"
        else:
            # тот же номер с буквами (JT…) и без них: берём с буквами, так он записан в системах перевозчиков
            value = max(cnt, key=lambda v: (cnt[v] + sum(c for u, c in cnt.items() if u != v and _digits(u) == _digits(v) and not v.isdigit()), not v.isdigit(), len(v)))
            src = "ocr"
        # если в группе есть более длинное чтение, которое содержит выбранное, берём полное (обрезанное — частая ошибка)
        longer = [v for v in cnt if len(_digits(v)) > len(_digits(value)) and _digits(value) in _digits(v)
                  and (not bar or any(x["value"] == v for x in bar))]
        if longer:
            value = max(longer, key=lambda v: (cnt[v], len(v)))
        n_ocr = sum(1 for x in g if x["src"] == "ocr")
        cx = sum(x["center"][0] for x in g) / len(g)
        cy = sum(x["center"][1] for x in g) / len(g)
        consistent = cnt[value] >= 2
        numbers.append({"value": value, "center": (cx, cy), "source": src,
                        "reads": n_ocr, "consistent": consistent})

    # Если штрих-код прочитан, одиночные «номера» из OCR, не подтверждённые
    # повтором, - обычно мусор (куски других чисел на накладной).
    # номер, который целиком входит в другой найденный номер, — это его обрезанное чтение, а не вторая накладная
    numbers = [n for n in numbers if not any(len(_digits(m["value"])) > len(_digits(n["value"])) >= 8
                                             and _digits(n["value"]) in _digits(m["value"]) for m in numbers)]

    # Если штрих-код прочитан, номера только из текста не берём совсем: это телефоны, номера заказов и т. п.
    # (на наклейке Yunda «马**18033253337» — телефон отправителя — читался как трек 818033253337)
    if any(n["source"] == "barcode" for n in numbers):
        numbers = [n for n in numbers if n["source"] == "barcode"]

    # --- телефоны получателя (Казахстан): 87XXXXXXXXX или +77XXXXXXXXX ---
    phones = []
    for ln in lines:
        txt = re.sub(r"[\s\-()]", "", ln["text"]).translate(DIGIT_FIX_PHONE)
        for m in PHONE_RE.finditer(txt):
            phones.append({"value": "8" + m.group(1), "center": ln["center"]})

    def phone_near(pt):
        if not phones or pt is None:
            return "", 0
        near = sorted(phones, key=lambda p: _dist(p["center"], pt))
        d0 = _dist(near[0]["center"], pt)
        if d0 > PHONE_MAX_DIST:
            return "", 0
        cnt = {}
        for p in near:
            if _dist(p["center"], pt) <= d0 + 120:
                cnt[p["value"]] = cnt.get(p["value"], 0) + 1
        v = max(cnt, key=cnt.get)
        return v, cnt[v]

    # --- сопоставление номер -> ближайший EXPO ---
    rows = []
    for n in numbers:
        best = min(exps, key=lambda e: _dist(e["center"], n["center"]), default=None)
        r = Row(barcode=n["value"], source=n["source"])
        if best:
            r.expo_raw, r.expo_code = best["raw"], best["code"]
        r.phone, r.phone_reads = phone_near(best["center"] if best else n["center"])
        if not r.phone and not best and len({p["value"] for p in phones}) == 1:
            # код EXPO не прочитан, а казахстанский телефон на наклейке один — это телефон получателя,
            # по нему сайт найдёт клиента (китайские номера отправителя под PHONE_RE не подходят)
            r.phone, r.phone_reads = phones[0]["value"], len(phones)
        notes = []
        if n["source"] == "ocr":
            notes.append(f"номер из OCR (прочитан {n['reads']}x"
                         + ("" if n["consistent"] else ", не подтверждён повтором") + ")")
        if not best:
            notes.append("код EXPO не найден")
        ok = (n["source"] == "barcode" or (n["reads"] >= 2 and n["consistent"])) and best and not best.get("unsure")
        if best and best.get("unsure"):
            notes.append(f"код {best['raw']} прочитан неуверенно")
        r.status = "ok" if ok else "check"
        r.note = "; ".join(notes)
        rows.append(r)

    if not rows:
        for e in exps:
            ph, reads = phone_near(e["center"])
            rows.append(Row(expo_raw=e["raw"], expo_code=e["code"], phone=ph, phone_reads=reads,
                            status="check", note="номер не найден"))

    return {"rows": [asdict(r) for r in rows],
            "debug": {"angles": angles, "barcodes": len(bcs), "ocr_lines": len(lines),
                      "candidates": [(c["value"], c["src"]) for c in cands]}}
