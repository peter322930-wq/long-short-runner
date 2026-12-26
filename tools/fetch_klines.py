#!/usr/bin/env python3
"""多空跑酷：抓「台灣時間某一整天」的 BTC/USDT 5 分鐘 K 線，驗證後存成 <日期>.json，並更新 latest.json、index.json。

用法：
  python3 fetch_klines.py <輸出資料夾>              抓昨天（台灣時間）；已經有就跳過
  python3 fetch_klines.py <輸出資料夾> 2026-12-25   抓指定日期
  python3 fetch_klines.py <輸出資料夾> --force      已經有也重抓

建議用 cron 每天台灣時間 00:07、00:30、02:00 各跑一次（已經有就跳過，失敗下次再補），輸出到網站的 _data/。
資料來源（MarketDataProvider）：先 Binance 公開行情（data-api.binance.vision），不行再 OKX；兩個都是不用金鑰的公開 K 線。
抓不到或驗證不過就不寫檔（絕不用亂數冒充），遊戲會改玩最近一個驗證過的日期。
"""
import json, os, sys, time, urllib.request, urllib.parse
from datetime import datetime, timedelta, timezone

TZ = timezone(timedelta(hours=8))   # Asia/Taipei，沒有夏令時間
STEP = 5 * 60 * 1000
N = 288
UA = {"User-Agent": "wujie-longshort/1.0"}


def get_json(url, tries=3):
    last = None
    for k in range(tries):
        try:
            req = urllib.request.Request(url, headers=UA)
            with urllib.request.urlopen(req, timeout=20) as r:
                return json.loads(r.read().decode("utf-8"))
        except Exception as e:   # 網路錯誤：等一下再試，有限次
            last = e
            time.sleep(2 + 3 * k)
    raise RuntimeError(f"抓不到 {url.split('?')[0]}：{last}")


def binance(start, end):
    q = urllib.parse.urlencode({"symbol": "BTCUSDT", "interval": "5m", "startTime": start, "endTime": end - 1, "limit": 1000})
    rows = get_json("https://data-api.binance.vision/api/v3/klines?" + q)
    return [[int(r[0]), float(r[1]), float(r[2]), float(r[3]), float(r[4]), float(r[5])] for r in rows]


def okx(start, end):
    out, after = {}, end   # history-candles 由新到舊，after＝只要比這個時間早的
    for _ in range(10):
        q = urllib.parse.urlencode({"instId": "BTC-USDT", "bar": "5m", "after": after, "limit": 100})
        d = get_json("https://www.okx.com/api/v5/market/history-candles?" + q)
        rows = d.get("data") or []
        if not rows:
            break
        for r in rows:
            t = int(r[0])
            if start <= t < end and r[8] == "1":   # r[8]＝這根 K 線已收盤
                out[t] = [t, float(r[1]), float(r[2]), float(r[3]), float(r[4]), float(r[5])]
        after = min(int(r[0]) for r in rows)
        if after <= start:
            break
    return [out[t] for t in sorted(out)]


PROVIDERS = [("Binance", binance), ("OKX", okx)]


def check(rows, start, end):
    """跟遊戲端 core.js 的 validateCandles 同一套規則。回傳錯誤訊息，沒錯回 None。"""
    seen = {}
    for r in rows:
        seen[r[0]] = r
    rows[:] = [seen[t] for t in sorted(seen)]   # 排序、去重
    if len(rows) != N:
        return f"只有 {len(rows)} 根（要 {N} 根）"
    for i, (t, o, h, l, c, v) in enumerate(rows):
        if t != start + i * STEP:
            return f"第 {i} 根時間不對"
        if not all(x == x and x not in (float("inf"),) for x in (o, h, l, c, v)):
            return f"第 {i} 根有非數字"
        if min(o, h, l, c) <= 0 or v < 0:
            return f"第 {i} 根價格或成交量不合理"
        if h < max(o, c) or l > min(o, c) or h < l:
            return f"第 {i} 根開高低收關係不合理"
    return None


def fetch_day(day):
    d0 = datetime(day.year, day.month, day.day, tzinfo=TZ)
    start = int(d0.timestamp() * 1000)
    end = start + N * STEP
    errs = []
    for name, fn in PROVIDERS:
        try:
            rows = fn(start, end)
            bad = check(rows, start, end)
            if bad is None:
                return name, rows
            errs.append(f"{name}: {bad}")
        except Exception as e:
            errs.append(f"{name}: {e}")
    raise RuntimeError("；".join(errs))


def write_atomic(path, obj):
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, separators=(",", ":"))
    os.replace(tmp, path)


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    force = "--force" in sys.argv
    if not args:
        print(__doc__); sys.exit(2)
    out = args[0]
    os.makedirs(out, exist_ok=True)
    if len(args) > 1:
        day = datetime.strptime(args[1], "%Y-%m-%d").date()
    else:
        day = (datetime.now(TZ) - timedelta(days=1)).date()
    if datetime(day.year, day.month, day.day, tzinfo=TZ) + timedelta(days=1) > datetime.now(TZ):
        print("這天還沒收盤，不抓"); sys.exit(1)
    ds = day.isoformat()
    path = os.path.join(out, ds + ".json")
    if os.path.exists(path) and not force:
        print("已經有了", ds)
    else:
        src, rows = fetch_day(day)
        write_atomic(path, {"date": ds, "timezone": "Asia/Taipei", "symbol": "BTC/USDT", "interval": "5m",
                            "source": src, "fetchedAt": datetime.now(TZ).isoformat(timespec="seconds"),
                            "candles": [[r[0], r[1], r[2], r[3], r[4], r[5]] for r in rows]})
        print("寫好", ds, src, len(rows))
    dates = sorted(f[:-5] for f in os.listdir(out) if len(f) == 15 and f.endswith(".json") and f[4] == "-")
    write_atomic(os.path.join(out, "index.json"), {"dates": dates[-60:]})
    latest = dates[-1]
    with open(os.path.join(out, latest + ".json"), encoding="utf-8") as f:
        write_atomic(os.path.join(out, "latest.json"), json.load(f))


if __name__ == "__main__":
    try:
        main()
    except Exception as e:
        print("失敗：", e); sys.exit(1)
