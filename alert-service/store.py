"""Alert log. Uses Postgres (Supabase) when DATABASE_URL is set; always keeps a memory copy
so a database problem never stops an alert from being sent."""
import itertools, logging, threading

log = logging.getLogger("alerts")
COLS = ("zone", "stage", "message", "ts", "created_ts", "status", "recipients", "sent", "error")


class Store:
    def __init__(self, url):
        self.url, self.mem, self.db_ids = url, {}, {}
        self.ids = itertools.count(1)
        self.lock = threading.Lock()
        self.ok = None

    def _query(self, sql, args=(), fetch=False):
        if not self.url:
            return None
        try:
            import psycopg2
            conn = psycopg2.connect(self.url, connect_timeout=3)
            try:
                with conn, conn.cursor() as cur:
                    cur.execute(sql, args)
                    rows = cur.fetchall() if fetch else True
            finally:
                conn.close()
            self.ok = True
            return rows
        except Exception as e:
            self.ok = False
            log.warning("database error: %s", type(e).__name__)
            return None

    def status(self):
        return "off" if not self.url else {None: "unused", True: "ok", False: "error"}[self.ok]

    def add(self, row):
        row = dict(row, status="queued", recipients=0, sent=0, error="")
        with self.lock:
            local = next(self.ids)
            self.mem[local] = dict(row, id=local)
        got = self._query("insert into alerts (%s) values (%s) returning id"
                          % (",".join(COLS), ",".join(["%s"] * len(COLS))),
                          [row[c] for c in COLS], fetch=True)
        if got:
            self.db_ids[local] = got[0][0]
        return local

    def finish(self, local, status, recipients, sent, error):
        self.mem[local].update(status=status, recipients=recipients, sent=sent, error=error)
        if local in self.db_ids:
            self._query("update alerts set status=%s, recipients=%s, sent=%s, error=%s where id=%s",
                        (status, recipients, sent, error, self.db_ids[local]))

    def latest(self, limit):
        rows = self._query("select id,%s from alerts order by id desc limit %%s" % ",".join(COLS),
                           (limit,), fetch=True)
        if rows is not None:
            return [dict(zip(("id",) + COLS, r)) for r in rows]
        with self.lock:
            return [dict(v) for v in list(self.mem.values())[::-1][:limit]]
