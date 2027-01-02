/*
 * cortex.store: the one place of Cortex that opens a database (SQLite).
 *
 *   import * as store from 'cortex.store';
 *   const db = store.open('flows', { mount: '/mnt/usb', limit: 1073741824 });
 *   if (!db) ... store.error()
 *
 *   db.info()                 { last_id, oldest, newest, rows, bytes, restarted }
 *   db.add([ row, ... ])      the ids rise
 *   db.set(id, { col: v })    a row that may already be gone
 *   db.flush()                null, or why not; until then nothing is kept
 *   db.find(where, limit)     rows, the highest id first
 *   db.total(where)           how many
 *   db.groups([ { name, col, where } ], top)
 *                             { name: { value: n, ..., _rest: n } }
 *   db.clear()                null, or why not; removes the files
 *   db.error(), db.close()
 *
 * where: a list, all must hold: { col, op, v: [ ... ] } or { any: [ ... ] }.
 * op: in, not_in (nothing passes), has (a part of the text, without case; %
 * and _ are plain), has_not (nothing passes), ge, lt.
 *
 * What is wrong: gone (the drive), readonly, full, damaged (the file was set
 * aside as .bad; the next open begins anew), busy, late (it took more than
 * LATE seconds), memory, io. open() gives null; flush() and clear() give the
 * word; the others raise, and db.error() has it.
 *
 * Rules of this file:
 * - No SQL comes from a caller. Tables and columns are the ones in DEFS, a
 *   name that is not there raises. Every value is bound.
 * - What is on a drive is not trusted: it may be damaged, or another one's.
 *   The file must be exactly the one this module would have made; no other
 *   database is attached, no extension loaded, and the SQL of a file is never
 *   run (no views, no triggers).
 * - The router's own flash only gets the stores that DEFS sends there, with
 *   few rows, and not more than FLASH_DAY writes a day. FLASH_FREE of it stays
 *   free for the settings.
 * - A table of DEFS only grows, by columns at its end, none of which the store
 *   needs (an older row has nothing there). Then the history stays when the
 *   firmware is updated, and also when an older one comes back: see columns().
 *
 * Licensed to the public under the GNU General Public License 2.0.
 */
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/statvfs.h>
#include <time.h>
#include <unistd.h>

#include <sqlite3.h>
#include <ucode/module.h>

#define DIR_DRIVE	".dttos"		/* on a drive (cortex-nas hides it from the network) */
#define DIR_RAM		"/var/run/cortex-store"
#define DIR_FLASH	"/etc/cortex/store"

#define APP_ID		0x44545453		/* "DTTS" */
#define PAGE		4096
#define CACHE_KB	2048
#define HEAP_MAX	(24 << 20)
#define LATE		90			/* s for one call */
#define LIMIT_MIN	(1 << 20)
#define LIMIT_MAX	4000000000LL		/* a file of FAT32 ends at 4 GB */
#define KEEP_FREE	(32 << 20)		/* of a drive; or 2 %, when that is more */
#define FLASH_DAY	96
#define FLASH_FREE	(512 << 10)		/* of the flash; or a quarter, when that is less */
#define NAME_MAX_LEN	1024
#define TEXT_MAX	65536
#define VALUES_MAX	512			/* of one condition */
#define BINDS_MAX	2000
#define GROUP_MAX	65536			/* different values counted for one list */
#define ID_MAX		(1LL << 53)
#define TIME_MAX	(1LL << 40)
#define HOUR		3600
#define SEEN_STEP	2048			/* a name's last row is noted at most this late */
#define CHUNK		2000			/* rows deleted at once */
#define CHECK_MAX	(8 << 20)		/* a file up to this size is checked whole, see known() */

enum type { T_INT, T_REAL, T_TEXT, T_NAME };	/* T_NAME: each text once, in the table names */
enum place { P_DRIVE, P_RAM, P_FLASH };

struct col {
	const char *name;
	enum type type;
	bool sum;				/* counted by the hour */
};

struct def {
	const char *name;
	enum place place;
	const char *time;			/* the column with the time of a row */
	bool sums;
	int64_t rows;				/* at most, 0: only the limit in bytes counts */
	const struct col *cols;
	size_t n;
};

static const struct col FLOWS[] = {
	{ "start", T_INT, false }, { "end", T_INT, false },
	{ "src", T_NAME, false }, { "dst", T_NAME, false },
	{ "sport", T_INT, false }, { "dport", T_INT, false }, { "proto", T_NAME, false },
	{ "result", T_NAME, true }, { "dir", T_NAME, false },
	{ "src_mac", T_NAME, false }, { "dst_mac", T_NAME, false },
	{ "host", T_NAME, false }, { "policy", T_NAME, false }, { "app", T_NAME, true },
	{ "cc", T_NAME, true }, { "in", T_NAME, false }, { "out", T_NAME, false },
	{ "src_cc", T_NAME, false }, { "dst_cc", T_NAME, false },
	{ "src_dev", T_NAME, false }, { "dst_dev", T_NAME, false },
	{ "site", T_NAME, true }, { "client", T_NAME, true },
};

static const struct col SPEEDTEST[] = {
	{ "time", T_INT, false }, { "job", T_TEXT, false }, { "trigger", T_TEXT, false },
	{ "down", T_REAL, false }, { "up", T_REAL, false },
	{ "latency", T_REAL, false }, { "jitter", T_REAL, false },
	{ "error", T_TEXT, false }, { "detail", T_TEXT, false },
};

static const struct col HEALTH[] = {
	{ "time", T_INT, false }, { "wan", T_TEXT, false }, { "ms", T_REAL, false },
};

static const struct col CHANAI[] = {
	{ "time", T_INT, false }, { "radio", T_TEXT, false }, { "type", T_TEXT, false }, { "detail", T_TEXT, false },
};

/* five-minute points of the latency targets */
static const struct col LATENCY[] = {
	{ "time", T_INT, false }, { "host", T_NAME, false },
	{ "avg", T_REAL, false }, { "min", T_REAL, false }, { "max", T_REAL, false }, { "loss", T_REAL, false },
};

/* bytes of each client by the hour */
static const struct col TRAFFIC[] = {
	{ "time", T_INT, false }, { "mac", T_NAME, false }, { "rx", T_INT, false }, { "tx", T_INT, false },
};

/* bytes/s of each interface by the hour, and the peak in it (collectd) */
static const struct col PORTS[] = {
	{ "time", T_INT, false }, { "dev", T_NAME, false },
	{ "rx", T_INT, false }, { "tx", T_INT, false }, { "rxmax", T_INT, false }, { "txmax", T_INT, false },
};

/* bytes of each client and application by the day (nlbwmon) */
static const struct col USAGE[] = {
	{ "time", T_INT, false }, { "mac", T_NAME, false }, { "app", T_NAME, false }, { "rx", T_INT, false }, { "tx", T_INT, false },
};

/* bytes of each Internet line by the day; the minutes whose bytes the hardware did not tell; the
   last day's hours, as JSON */
static const struct col LINES[] = {
	{ "time", T_INT, false }, { "line", T_NAME, false }, { "rx", T_INT, false }, { "tx", T_INT, false },
	{ "gaps", T_INT, false }, { "hours", T_TEXT, false },
};

#define COLS(c) c, sizeof(c) / sizeof(c[0])
static const struct def DEFS[] = {
	{ "flows", P_DRIVE, "start", true, 0, COLS(FLOWS) },
	{ "speedtest", P_FLASH, "time", false, 100, COLS(SPEEDTEST) },
	{ "health", P_FLASH, "time", false, 3000, COLS(HEALTH) },
	{ "chanai", P_FLASH, "time", false, 500, COLS(CHANAI) },
	/* 13 months of 8 lines */
	{ "lines", P_FLASH, "time", false, 3200, COLS(LINES) },
	/* 40 days of 6 targets, and of 64 clients with the hour's own row */
	{ "latency", P_DRIVE, "time", false, 70000, COLS(LATENCY) },
	{ "traffic", P_DRIVE, "time", false, 62400, COLS(TRAFFIC) },
	{ "ports", P_DRIVE, "time", false, 24000, COLS(PORTS) },
	{ "usage", P_DRIVE, "time", false, 9000, COLS(USAGE) },
};
#define COLS_MAX 32

struct name_slot { char *text; size_t len; int64_t id, seen; };
#define SLOTS 512

struct db {
	const struct def *def;
	sqlite3 *sq;
	char *mount, *path, *bad, *journal, *stamp;
	size_t have;				/* columns in the file: more than def->n after a newer firmware */
	dev_t dev;
	int64_t limit, last;
	const char *error;
	bool restarted, writing, cleared, checked;
	struct timespec end;
	sqlite3_stmt *insert, *name_get, *name_add, *name_seen, *name_text, *span, *sum;
	struct name_slot slot[SLOTS];
};

static const char *open_error;
static uc_resource_type_t *db_type;

/* ------------------------------------------------------------------ files */

/* the host tests keep everything in a folder of their own */
static const char *root(void)
{
#ifdef STORE_TEST
	const char *r = getenv("CORTEX_STORE_ROOT");
	return r ? r : "/nonexistent";
#else
	return "";
#endif
}

/* the drive is there: a mounted file system, not a folder of the router */
static const char *mounted(struct db *d)
{
	struct stat st, up;
	char *p;
	int rc;

	if (stat(d->mount, &st) || !S_ISDIR(st.st_mode))
		return "gone";
	if (d->dev && st.st_dev != d->dev)
		return "gone";
#ifndef STORE_TEST
	if (!d->dev) {
		if (asprintf(&p, "%s/..", d->mount) < 0)
			return "memory";
		rc = stat(p, &up);
		free(p);
		if (rc || up.st_dev == st.st_dev || stat("/", &up) || up.st_dev == st.st_dev)
			return "gone";
	}
#else
	(void)up; (void)p; (void)rc;
#endif
	d->dev = st.st_dev;
	return NULL;
}

static int64_t size_of(const char *path)
{
	struct stat st;

	return lstat(path, &st) ? 0 : st.st_size;
}

static const char *from_errno(int e)
{
	switch (e) {
	case EROFS: case EACCES: case EPERM: return "readonly";
	case ENOSPC: case EDQUOT: return "full";
	case ENODEV: case ENXIO: case ENOENT: case ESTALE: return "gone";
	case ENOMEM: return "memory";
	}
	return "io";
}

static void shut(struct db *d)
{
	sqlite3_stmt *s;

	if (!d->sq)
		return;
	while ((s = sqlite3_next_stmt(d->sq, NULL)))
		sqlite3_finalize(s);
	d->insert = d->name_get = d->name_add = d->name_seen = d->name_text = d->span = d->sum = NULL;
	if (d->writing)
		sqlite3_exec(d->sq, "ROLLBACK", NULL, NULL, NULL);
	d->writing = false;
	sqlite3_close(d->sq);
	d->sq = NULL;
	for (size_t i = 0; i < SLOTS; i++) {
		free(d->slot[i].text);
		d->slot[i].text = NULL;
	}
}

/* a file, a link or an empty folder; true when nothing is there any more */
static bool gone(const char *path)
{
	return !unlink(path) || errno == ENOENT || !rmdir(path);
}

/* the file is not (or no longer) one of ours: out of the way, one is kept */
static void set_aside(struct db *d)
{
	shut(d);
	gone(d->bad);
	if (rename(d->path, d->bad) && errno != ENOENT)
		gone(d->path);
	gone(d->journal);
	if (size_of(d->bad) > d->limit / 2)
		gone(d->bad);
}

/* ---------------------------------------------------------------- errors */

static const char *word(struct db *d, int rc)
{
	int e = d->sq ? sqlite3_system_errno(d->sq) : 0;

	if (d->mount && mounted(d))
		return "gone";
	switch (rc & 0xff) {
	case SQLITE_CORRUPT: case SQLITE_NOTADB: case SQLITE_SCHEMA: return "damaged";
	case SQLITE_FULL: return "full";
	case SQLITE_READONLY: case SQLITE_PERM: return "readonly";
	case SQLITE_BUSY: case SQLITE_LOCKED: return "busy";
	case SQLITE_INTERRUPT: return "late";
	case SQLITE_NOMEM: return "memory";
	case SQLITE_IOERR: case SQLITE_CANTOPEN: return e ? from_errno(e) : "io";
	}
	return "io";
}

/* -> false. Nothing of what was not flushed stays */
static bool failed(struct db *d, int rc)
{
	d->error = word(d, rc);
	if (!strcmp(d->error, "damaged"))
		set_aside(d);
	else if (d->writing) {
		sqlite3_exec(d->sq, "ROLLBACK", NULL, NULL, NULL);
		d->writing = false;
	}
	return false;
}

static int watch(void *p)
{
	struct db *d = p;
	struct timespec t;

	clock_gettime(CLOCK_MONOTONIC, &t);
	return t.tv_sec > d->end.tv_sec;
}

static void begin_call(struct db *d)
{
	d->error = NULL;
	clock_gettime(CLOCK_MONOTONIC, &d->end);
	d->end.tv_sec += LATE;
}

/* -------------------------------------------------------------- statements */

/* fixed text of this file only */
static bool run(struct db *d, const char *sql)
{
	int rc = sqlite3_exec(d->sq, sql, NULL, NULL, NULL);

	return rc == SQLITE_OK || failed(d, rc);
}

static sqlite3_stmt *prepare(struct db *d, const char *sql, bool keep)
{
	sqlite3_stmt *s = NULL;
	int rc = sqlite3_prepare_v3(d->sq, sql, -1, keep ? SQLITE_PREPARE_PERSISTENT : 0, &s, NULL);

	if (rc != SQLITE_OK) {
		sqlite3_finalize(s);
		failed(d, rc);
		return NULL;
	}
	return s;
}

static bool done(struct db *d, sqlite3_stmt *s)
{
	int rc = sqlite3_step(s);

	sqlite3_reset(s);
	return rc == SQLITE_DONE || rc == SQLITE_ROW || failed(d, rc);
}

/* one number; false when it failed, *out untouched without a row or value */
static bool number(struct db *d, const char *sql, int64_t *out)
{
	sqlite3_stmt *s = prepare(d, sql, false);
	int rc;

	if (!s)
		return false;
	rc = sqlite3_step(s);
	if (rc == SQLITE_ROW && sqlite3_column_type(s, 0) != SQLITE_NULL)
		*out = sqlite3_column_int64(s, 0);
	sqlite3_finalize(s);
	return rc == SQLITE_ROW || rc == SQLITE_DONE || failed(d, rc);
}

/* only what this file needs */
static int allowed(void *p, int what, const char *a, const char *b, const char *c, const char *t)
{
	(void)p; (void)c; (void)t;
	switch (what) {
	case SQLITE_SELECT: case SQLITE_READ: case SQLITE_INSERT: case SQLITE_UPDATE:
	case SQLITE_DELETE: case SQLITE_TRANSACTION:
		return a && !strncmp(a, "sqlite_", 7) ? SQLITE_DENY : SQLITE_OK;
	case SQLITE_FUNCTION:
		for (const char *const *f = (const char *const[]){ "instr", "lower", "count", "sum", "min", "max", NULL }; *f; f++)
			if (b && !strcmp(b, *f))
				return SQLITE_OK;
		return SQLITE_DENY;
	case SQLITE_PRAGMA:
		for (const char *const *f = (const char *const[]){ "page_count", "freelist_count", "max_page_count", "incremental_vacuum", NULL }; *f; f++)
			if (a && !strcmp(a, *f))
				return SQLITE_OK;
		return SQLITE_DENY;
	}
	return SQLITE_DENY;
}

/* ------------------------------------------------------------------ schema */

#define SCHEMA_MAX 6
#define ROWS_BEGIN "CREATE TABLE rows(id INTEGER PRIMARY KEY"
#define ROWS_END ") STRICT"
static const char *const TYPE[] = { "INTEGER", "REAL", "TEXT", "INTEGER" };	/* of enum type */

static bool has_names(const struct def *def)
{
	for (size_t i = 0; i < def->n; i++)
		if (def->cols[i].type == T_NAME)
			return true;
	return false;
}

/* the statements that make the file of a store; sqlite3_free() each */
static int schema(const struct def *def, char *out[SCHEMA_MAX])
{
	sqlite3_str *s = sqlite3_str_new(NULL);
	int n = 0;

	sqlite3_str_appendall(s, ROWS_BEGIN);
	for (size_t i = 0; i < def->n; i++)
		sqlite3_str_appendf(s, ",\"%w\" %s", def->cols[i].name, TYPE[def->cols[i].type]);
	sqlite3_str_appendall(s, ROWS_END);
	out[n++] = sqlite3_str_finish(s);
	if (has_names(def)) {
		out[n++] = sqlite3_mprintf("CREATE TABLE names(id INTEGER PRIMARY KEY,seen INTEGER NOT NULL,text TEXT NOT NULL) STRICT");
		out[n++] = sqlite3_mprintf("CREATE UNIQUE INDEX names_text ON names(text)");
	}
	if (def->sums) {
		out[n++] = sqlite3_mprintf("CREATE TABLE spans(hour INTEGER PRIMARY KEY,n INTEGER NOT NULL,first INTEGER NOT NULL,last INTEGER NOT NULL,cut INTEGER NOT NULL) STRICT");
		out[n++] = sqlite3_mprintf("CREATE TABLE sums(col INTEGER NOT NULL,hour INTEGER NOT NULL,val INTEGER NOT NULL,n INTEGER NOT NULL,PRIMARY KEY(col,hour,val)) STRICT,WITHOUT ROWID");
	}
	if (def->place == P_FLASH)
		out[n++] = sqlite3_mprintf("CREATE TABLE days(day INTEGER PRIMARY KEY,n INTEGER NOT NULL) STRICT");
	return n;
}

/* How many columns the table rows of a file has, 0: it is not ours. All that
 * both have must be the same. Fewer: an older firmware made it, add_columns()
 * adds the rest. More: a newer one did, its columns stay as they are. */
static size_t columns(const struct def *def, const char *sql)
{
	size_t n = 0, len, type;
	const char *name;

	if (strncmp(sql, ROWS_BEGIN, strlen(ROWS_BEGIN)))
		return 0;
	sql += strlen(ROWS_BEGIN);
	for (; !strncmp(sql, ",\"", 2) && n < COLS_MAX; n++) {
		name = sql + 2;
		len = strspn(name, "abcdefghijklmnopqrstuvwxyz0123456789_");
		if (!len || len > 32 || strncmp(name + len, "\" ", 2))
			return 0;
		sql = name + len + 2;
		for (type = T_INT; type <= T_TEXT && strncmp(sql, TYPE[type], strlen(TYPE[type])); type++);
		if (type > T_TEXT)
			return 0;
		sql += strlen(TYPE[type]);
		if (n < def->n && (strlen(def->cols[n].name) != len || memcmp(def->cols[n].name, name, len) ||
		    strcmp(TYPE[def->cols[n].type], TYPE[type])))
			return 0;
	}
	return strcmp(sql, ROWS_END) ? 0 : n;
}

/* 1: this file is ours, with d->have columns; 0: it is empty, -1: it is another one */
static int ours(struct db *d)
{
	char *want[SCHEMA_MAX];
	int n = schema(d->def, want), i = 0, rc, r = 1;
	int64_t app = 0;
	sqlite3_stmt *s;

	if (!number(d, "PRAGMA application_id", &app))
		r = -1;
	s = r < 0 ? NULL : prepare(d, "SELECT sql FROM sqlite_schema ORDER BY rowid", false);
	if (!s)
		r = -1;
	while (r > 0 && (rc = sqlite3_step(s)) != SQLITE_DONE) {
		const char *sql = rc == SQLITE_ROW ? (const char *)sqlite3_column_text(s, 0) : NULL;

		if (!sql || i >= n || !want[i] || (i ? strcmp(sql, want[i]) : !(d->have = columns(d->def, sql))))
			r = -1;
		i++;
	}
	sqlite3_finalize(s);
	if (r > 0 && !i && !app)
		r = 0;
	else if (i != n || app != APP_ID)
		r = -1;
	for (i = 0; i < n; i++)
		sqlite3_free(want[i]);
	return r;
}

/* The columns that the file does not have yet. SQLite's own ALTER TABLE would
 * read every row for that, which takes minutes with a big history on a slow
 * drive. What it writes in the end is this text: a row that is shorter than
 * its table has nothing in the last columns. */
static bool add_columns(struct db *d)
{
	char *want[SCHEMA_MAX];
	sqlite3_stmt *s = NULL;
	int n = schema(d->def, want);
	int64_t version = 0;
	bool ok;

	sqlite3_db_config(d->sq, SQLITE_DBCONFIG_DEFENSIVE, 0, NULL);
	ok = run(d, "BEGIN IMMEDIATE");
	d->writing = ok;
	ok = ok && number(d, "PRAGMA schema_version", &version) && run(d, "PRAGMA writable_schema=ON") &&
		(s = prepare(d, "UPDATE sqlite_schema SET sql=?1 WHERE type='table' AND name='rows'", false));
	if (ok) {
		sqlite3_bind_text(s, 1, want[0], -1, SQLITE_TRANSIENT);	/* without memory: NULL, and ours() says no */
		ok = done(d, s);
		if (d->sq)
			sqlite3_finalize(s);
	}
	for (int i = 0; i < n; i++)
		sqlite3_free(want[i]);
	if (ok) {
		char sql[64];

		/* so that every program that has the file open reads the new text */
		snprintf(sql, sizeof(sql), "PRAGMA schema_version=%lld", (long long)((version + 1) & 0x7fffffff));
		ok = run(d, sql) && run(d, "COMMIT");
	}
	if (ok)
		d->writing = false;
	if (!d->sq)
		return false;
	ok = ok && run(d, "PRAGMA writable_schema=RESET");
	if (d->sq)
		sqlite3_db_config(d->sq, SQLITE_DBCONFIG_DEFENSIVE, 1, NULL);
	return ok && ((ours(d) == 1 && d->have == d->def->n) || d->error || failed(d, SQLITE_CORRUPT));
}

static bool create(struct db *d)
{
	char *want[SCHEMA_MAX], *app = sqlite3_mprintf("PRAGMA application_id=%d", APP_ID);
	int n = schema(d->def, want);
	bool ok = app && run(d, "BEGIN IMMEDIATE");

	for (int i = 0; i < n; i++) {
		ok = ok && want[i] && run(d, want[i]);
		sqlite3_free(want[i]);
	}
	ok = ok && run(d, app) && run(d, "COMMIT");
	sqlite3_free(app);
	return ok;
}

/* ------------------------------------------------------------------ opening */

/* What lies at our names before SQLite sees it: plain files only, and no
 * journal that names another file. SQLite deletes the file named at the end of
 * a journal once it has gone back, so one from a stranger's drive could take
 * any file of the router with it. */
static bool plain(struct db *d)
{
	static const unsigned char MAGIC[8] = { 0xd9, 0xd5, 0x05, 0xf9, 0x20, 0xa1, 0x63, 0xd7 };
	unsigned char b[8];
	struct stat st;
	bool ok = true;
	int fd;

	if (!lstat(d->path, &st)) {
		if (!S_ISREG(st.st_mode))
			return false;
		/* its journal is a file beside it, not the shared memory of WAL */
		if (st.st_size >= 100) {
			fd = open(d->path, O_RDONLY | O_NOFOLLOW | O_CLOEXEC);
			if (fd < 0)
				return true;	/* SQLite says what is wrong */
			ok = pread(fd, b, 2, 18) == 2 && b[0] == 1 && b[1] == 1;
			close(fd);
		}
	}
	if (ok && !lstat(d->journal, &st)) {
		if (!S_ISREG(st.st_mode))
			return false;
		fd = open(d->journal, O_RDONLY | O_NOFOLLOW | O_CLOEXEC);
		if (fd < 0)
			return true;
		if (st.st_size > 16 && pread(fd, b, 8, st.st_size - 8) == 8 && !memcmp(b, MAGIC, 8))
			ok = false;
		close(fd);
	}
	return ok;
}

/* A check of the whole file takes longer than most answers, and a chart opens
 * its store each time. So what was whole is noted in RAM, with the file's
 * size and time: as long as it is that file, only this module has written to
 * it. A write that was cut off leaves its journal, and a restart leaves no note. */
static bool stamp_of(struct db *d, char out[160])
{
	struct stat st;

	if (lstat(d->path, &st))
		return false;
	snprintf(out, 160, "%llu %llu %lld %lld.%09ld\n", (unsigned long long)st.st_dev, (unsigned long long)st.st_ino,
		(long long)st.st_size, (long long)st.st_mtim.tv_sec, (long)st.st_mtim.tv_nsec);
	return true;
}

static bool known(struct db *d)
{
	char is[160], was[160];
	static const char none[8];
	ssize_t n;
	int fd;

	fd = open(d->journal, O_RDONLY | O_NOFOLLOW | O_CLOEXEC);
	if (fd >= 0) {
		n = read(fd, is, sizeof(none));
		close(fd);
		if (n && (n != sizeof(none) || memcmp(is, none, n)))
			return false;
	}
	fd = open(d->stamp, O_RDONLY | O_NOFOLLOW | O_CLOEXEC);
	if (fd < 0)
		return false;
	n = read(fd, was, sizeof(was) - 1);
	close(fd);
	if (n <= 0 || !stamp_of(d, is))
		return false;
	was[n] = 0;
	return !strcmp(is, was);
}

/* without a note the next open checks again, so nothing here is an error */
static void note(struct db *d, const char *text)
{
	int fd;

	fd = open(d->stamp, O_WRONLY | O_CREAT | O_TRUNC | O_NOFOLLOW | O_CLOEXEC, 0600);
	if (fd < 0)
		return;
	if (write(fd, text, strlen(text)) < 0)
		unlink(d->stamp);
	close(fd);
}

static bool connect_db(struct db *d)
{
	int64_t n = 0, last = 0;
	bool whole = known(d);
	char text[160];
	int rc, r;

	d->checked = false;
	rc = sqlite3_open_v2(d->path, &d->sq, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_NOFOLLOW |
		SQLITE_OPEN_NOMUTEX | SQLITE_OPEN_PRIVATECACHE | SQLITE_OPEN_EXRESCODE, NULL);
	if (rc != SQLITE_OK)
		return failed(d, rc);

	sqlite3_busy_timeout(d->sq, 5000);
	sqlite3_progress_handler(d->sq, 20000, watch, d);
	sqlite3_db_config(d->sq, SQLITE_DBCONFIG_DEFENSIVE, 1, NULL);
	sqlite3_db_config(d->sq, SQLITE_DBCONFIG_TRUSTED_SCHEMA, 0, NULL);
	sqlite3_db_config(d->sq, SQLITE_DBCONFIG_DQS_DML, 0, NULL);
	sqlite3_db_config(d->sq, SQLITE_DBCONFIG_DQS_DDL, 0, NULL);
	sqlite3_db_config(d->sq, SQLITE_DBCONFIG_ENABLE_TRIGGER, 0, NULL);
	sqlite3_db_config(d->sq, SQLITE_DBCONFIG_ENABLE_VIEW, 0, NULL);
	sqlite3_db_config(d->sq, SQLITE_DBCONFIG_ENABLE_LOAD_EXTENSION, 0, NULL);
	sqlite3_limit(d->sq, SQLITE_LIMIT_ATTACHED, 0);
	sqlite3_limit(d->sq, SQLITE_LIMIT_LENGTH, 1 << 20);
	sqlite3_limit(d->sq, SQLITE_LIMIT_SQL_LENGTH, 1 << 18);
	sqlite3_limit(d->sq, SQLITE_LIMIT_VARIABLE_NUMBER, BINDS_MAX);
	sqlite3_limit(d->sq, SQLITE_LIMIT_WORKER_THREADS, 0);

	if (!run(d, "PRAGMA cell_size_check=ON;PRAGMA mmap_size=0;PRAGMA temp_store=MEMORY;PRAGMA foreign_keys=OFF"))
		return false;
	r = ours(d);
	if (r < 0) {
		/* a file that could not be read is out of the way already */
		if (!d->error) {
			d->error = "damaged";
			set_aside(d);
		}
		return false;
	}
	if (!r && !run(d, "PRAGMA page_size=4096;PRAGMA auto_vacuum=INCREMENTAL"))
		return false;
	/* one journal that stays: the least to go wrong on FAT when the power goes */
	if (!run(d, d->def->place == P_RAM ? "PRAGMA journal_mode=MEMORY;PRAGMA synchronous=OFF" :
			"PRAGMA journal_mode=PERSIST;PRAGMA journal_size_limit=1048576;PRAGMA synchronous=FULL"))
		return false;
	{
		char sql[64];

		snprintf(sql, sizeof(sql), "PRAGMA cache_size=-%d", CACHE_KB);
		if (!run(d, sql))
			return false;
	}
	if (!r && !create(d))
		return false;
	if (!r)
		d->have = d->def->n;
	if (d->have < d->def->n) {
		whole = false;
		if (!add_columns(d))
			return false;
	}
	if (r && !whole && size_of(d->path) <= CHECK_MAX) {
		sqlite3_stmt *s = prepare(d, "PRAGMA quick_check(1)", false);
		bool ok, same = stamp_of(d, text);

		if (!s)
			return false;
		rc = sqlite3_step(s);
		ok = rc == SQLITE_ROW && sqlite3_column_text(s, 0) && !strcmp((const char *)sqlite3_column_text(s, 0), "ok");
		sqlite3_finalize(s);
		if (!ok)
			return failed(d, rc == SQLITE_ROW ? SQLITE_CORRUPT : rc);
		if (same)
			note(d, text);
		whole = true;
	}
	d->checked = whole || !r;
	if (!number(d, "SELECT max(id) FROM rows", &last) || !number(d, "PRAGMA page_size", &n))
		return false;
	if (last < 0 || last >= ID_MAX || n != PAGE)
		return failed(d, SQLITE_CORRUPT);
	d->last = last;
	sqlite3_set_authorizer(d->sq, allowed, NULL);
	return true;
}

static void free_db(void *p)
{
	struct db *d = p;

	if (!d)
		return;
	shut(d);
	free(d->mount); free(d->path); free(d->bad); free(d->journal); free(d->stamp);
	free(d);
}

/* above: make the folders above it as well (never on a drive) */
static const char *make_dir(char *dir, bool above)
{
	struct stat st;

	for (char *p = dir + 1; above && (p = strchr(p, '/')); p++) {
		*p = 0;
		mkdir(dir, 0755);
		*p = '/';
	}
	if (mkdir(dir, 0700) && errno != EEXIST)
		return from_errno(errno);
	if (lstat(dir, &st))
		return from_errno(errno);
	return S_ISDIR(st.st_mode) ? NULL : "io";
}

static uc_value_t *store_open(uc_vm_t *vm, size_t nargs)
{
	uc_value_t *name = uc_fn_arg(0), *o = uc_fn_arg(1), *mount = ucv_object_get(o, "mount", NULL);
	uc_value_t *limit = ucv_object_get(o, "limit", NULL);
	const struct def *def = NULL;
	struct stat st;
	struct db *d;
	char *dir = NULL;
	bool made = true;

	open_error = NULL;
	for (size_t i = 0; i < sizeof(DEFS) / sizeof(DEFS[0]); i++)
		if (ucv_type(name) == UC_STRING && !strcmp(ucv_string_get(name), DEFS[i].name))
			def = &DEFS[i];
	if (!def || (def->place == P_DRIVE) != (ucv_type(mount) == UC_STRING)) {
		uc_vm_raise_exception(vm, EXCEPTION_TYPE, "cortex.store: no such store, or not there");
		return NULL;
	}

	d = calloc(1, sizeof(*d));
	if (!d)
		return NULL;
	d->def = def;
	d->limit = ucv_type(limit) == UC_INTEGER ? ucv_int64_get(limit) : def->place == P_DRIVE ? 1 << 28 : 4 << 20;
	if (d->limit < LIMIT_MIN) d->limit = LIMIT_MIN;
	if (d->limit > LIMIT_MAX) d->limit = LIMIT_MAX;
	begin_call(d);

	if (def->place == P_DRIVE) {
		d->mount = realpath(ucv_string_get(mount), NULL);
		d->error = d->mount ? mounted(d) : "gone";
		made = !d->error && asprintf(&dir, "%s/" DIR_DRIVE, d->mount) >= 0;
	}
	else
		made = asprintf(&dir, "%s%s", root(), def->place == P_RAM ? DIR_RAM : DIR_FLASH) >= 0;
	if (asprintf(&d->stamp, "%s" DIR_RAM "/%s.whole", root(), def->name) < 0) {
		d->stamp = NULL;
		made = false;
	}
	if (made && asprintf(&d->path, "%s/%s.db", dir, def->name) >= 0 && asprintf(&d->bad, "%s.bad", d->path) >= 0 &&
	    asprintf(&d->journal, "%s-journal", d->path) >= 0)
		d->error = make_dir(dir, !d->mount);
	else if (!d->error)
		d->error = "memory";
	free(dir);
	if (d->error)
		goto out;
	if (asprintf(&dir, "%s" DIR_RAM, root()) >= 0) {
		make_dir(dir, true);
		free(dir);
	}

	/* begun anew, with the damaged one still beside it */
	if (!plain(d))
		set_aside(d);
	made = lstat(d->path, &st) != 0;
	if (!connect_db(d) && d->error && !strcmp(d->error, "damaged")) {
		d->error = NULL;
		made = true;
		connect_db(d);
	}
	d->restarted = made && !lstat(d->bad, &st);
	if (!d->error)
		return ucv_resource_new(db_type, d);
out:
	open_error = d->error;
	free_db(d);
	return NULL;
}

/* ------------------------------------------------------------------ writing */

static int64_t hour_of(int64_t t) { return t / HOUR; }

static int find_col(const struct def *def, const char *name)
{
	for (size_t i = 0; i < def->n; i++)
		if (!strcmp(def->cols[i].name, name))
			return i;
	return -1;
}

static int64_t used_pages(struct db *d, int64_t *all)
{
	int64_t n = 0, unused = 0;

	if (!number(d, "PRAGMA page_count", &n) || !number(d, "PRAGMA freelist_count", &unused))
		return -1;
	*all = n;
	return n - unused;
}

/* the oldest rows, up to CHUNK of them or `most`. -> how many, -1: it failed */
static int64_t drop_oldest(struct db *d, int64_t most)
{
	sqlite3_stmt *s, *u, *x;
	int64_t to = 0, n = 0, before = 0, after = 0, step;
	char sql[256];
	int rc;

	if (most > CHUNK || most <= 0)
		most = CHUNK;
	snprintf(sql, sizeof(sql), "SELECT max(id) FROM (SELECT id FROM rows ORDER BY id LIMIT %lld)", (long long)most);
	if (!number(d, "SELECT min(id) FROM rows", &before) || !number(d, sql, &to))
		return -1;
	if (!to)
		return 0;
	if (d->def->sums) {
		snprintf(sql, sizeof(sql), "SELECT \"%s\"/3600,count(*) FROM rows WHERE id<=?1 GROUP BY 1", d->def->time);
		s = prepare(d, sql, false);
		u = s ? prepare(d, "UPDATE spans SET n=n-?2,first=max(first,?3),cut=1 WHERE hour=?1", false) : NULL;
		if (!u)
			return -1;
		sqlite3_bind_int64(s, 1, to);
		while ((rc = sqlite3_step(s)) == SQLITE_ROW) {
			sqlite3_bind_int64(u, 1, sqlite3_column_int64(s, 0));
			sqlite3_bind_int64(u, 2, sqlite3_column_int64(s, 1));
			sqlite3_bind_int64(u, 3, to + 1);
			if (!done(d, u))
				return -1;
		}
		if (rc != SQLITE_DONE) {
			failed(d, rc);
			return -1;
		}
		sqlite3_finalize(s);
		sqlite3_finalize(u);
		/* an hour without rows: its sums go, one column after the other (the key begins with it) */
		for (size_t i = 0; i < d->have; i++) {
			if (i < d->def->n && !d->def->cols[i].sum)
				continue;
			snprintf(sql, sizeof(sql), "DELETE FROM sums WHERE col=%zu AND hour IN (SELECT hour FROM spans WHERE n<=0)", i);
			if (!run(d, sql))
				return -1;
		}
		if (!run(d, "DELETE FROM spans WHERE n<=0"))
			return -1;
	}
	x = prepare(d, "DELETE FROM rows WHERE id<=?1", false);
	if (!x)
		return -1;
	sqlite3_bind_int64(x, 1, to);
	rc = sqlite3_step(x);
	n = sqlite3_changes(d->sq);
	sqlite3_finalize(x);
	if (rc != SQLITE_DONE) {
		failed(d, rc);
		return -1;
	}
	after = to + 1;
	/* names that no row has any more: a look at all of them, so not each time */
	step = (d->last - after) / 64;
	if (step < SEEN_STEP)
		step = SEEN_STEP;
	if (d->name_get && before / step != after / step) {
		x = prepare(d, "DELETE FROM names WHERE seen<?1", false);
		if (!x)
			return -1;
		sqlite3_bind_int64(x, 1, after - SEEN_STEP);
		rc = sqlite3_step(x);
		sqlite3_finalize(x);
		if (rc != SQLITE_DONE) {
			failed(d, rc);
			return -1;
		}
		for (size_t i = 0; i < SLOTS; i++) {
			free(d->slot[i].text);
			d->slot[i].text = NULL;
		}
	}
	return n;
}

/* room for what comes: below the limit, and with enough left on the drive */
static bool make_room(struct db *d)
{
	int64_t all = 0, used, most = d->limit / PAGE, roof, rows, n;
	struct statvfs fs;
	char sql[64];

	n = size_of(d->bad) / PAGE;
	most -= n;
	used = used_pages(d, &all);
	if (used < 0)
		return false;
	if (d->mount) {
		int64_t left, keep;

		if (statvfs(d->mount, &fs)) {
			d->error = from_errno(errno);
			return false;
		}
		left = (int64_t)fs.f_bavail * fs.f_frsize;
		keep = (int64_t)fs.f_blocks * fs.f_frsize / 50;
		if (keep < KEEP_FREE)
			keep = KEEP_FREE;
#ifdef STORE_TEST
		if (getenv("CORTEX_STORE_KEEP"))
			keep = atoll(getenv("CORTEX_STORE_KEEP"));
#endif
		if (most > all + (left - keep) / PAGE)
			most = all + (left - keep) / PAGE;
		if (most < LIMIT_MIN / PAGE) {
			d->error = "full";
			return false;
		}
	}
	roof = most;
	if (d->def->place == P_FLASH) {
		int64_t left, keep;

		if (statvfs(d->path, &fs)) {
			d->error = from_errno(errno);
			return false;
		}
		left = (int64_t)fs.f_bavail * fs.f_frsize;
		keep = (int64_t)fs.f_blocks * fs.f_frsize / 4;
		if (keep > FLASH_FREE)
			keep = FLASH_FREE;
#ifdef STORE_TEST
		if (getenv("CORTEX_STORE_KEEP"))
			keep = atoll(getenv("CORTEX_STORE_KEEP"));
#endif
		/* what is there stays: a history is not worth less because apps took the room */
		if (left < keep) {
			d->error = "full";
			return false;
		}
		if (roof > all + (left - keep) / PAGE)
			roof = all + (left - keep) / PAGE;
	}
	/* the rows of one time fit into the last twentieth */
	for (int i = 0; i < 64 && used > most - most / 20; i++) {
		n = drop_oldest(d, 0);
		if (n < 0)
			return false;
		used = used_pages(d, &all);
		if (!n || used < 0)
			break;
	}
	if (d->def->rows) {
		rows = 0;
		if (!number(d, "SELECT count(*) FROM rows", &rows))
			return false;
		if (rows >= d->def->rows && drop_oldest(d, rows - d->def->rows + 1) < 0)
			return false;
	}
	/* a limit that was made smaller: the file follows, a part each time */
	if (all > most && !run(d, "PRAGMA incremental_vacuum(4096)"))
		return false;
	snprintf(sql, sizeof(sql), "PRAGMA max_page_count=%lld", (long long)(roof > all ? roof : all));
	return run(d, sql);
}

/* the flash wears: a store there takes so many writes a day */
static bool count_day(struct db *d)
{
	char sql[160];
	long long day = time(NULL) / 86400;
	int64_t n = 0;

	snprintf(sql, sizeof(sql), "SELECT n FROM days WHERE day=%lld", day);
	if (!number(d, sql, &n))
		return false;
	if (n >= FLASH_DAY) {
		failed(d, SQLITE_BUSY);
		return false;
	}
	snprintf(sql, sizeof(sql), "DELETE FROM days WHERE day<>%lld;INSERT INTO days VALUES(%lld,1) ON CONFLICT(day) DO UPDATE SET n=n+1", day, day);
	return run(d, sql);
}

static bool start_writing(struct db *d)
{
	const struct def *def = d->def;
	sqlite3_str *s;
	char *sql;

	if (d->writing)
		return true;
	if (!d->insert) {
		s = sqlite3_str_new(NULL);
		sqlite3_str_appendall(s, "INSERT INTO rows(id");
		for (size_t i = 0; i < def->n; i++)
			sqlite3_str_appendf(s, ",\"%w\"", def->cols[i].name);
		sqlite3_str_appendall(s, ") VALUES(?1");
		for (size_t i = 0; i < def->n; i++)
			sqlite3_str_appendf(s, ",?%d", (int)i + 2);
		sqlite3_str_appendall(s, ")");
		sql = sqlite3_str_finish(s);
		d->insert = sql ? prepare(d, sql, true) : NULL;
		sqlite3_free(sql);
		if (!d->insert)
			return false;
		if (has_names(def)) {
			d->name_get = prepare(d, "SELECT id,seen FROM names WHERE text=?1", true);
			d->name_add = d->name_get ? prepare(d, "INSERT INTO names(seen,text) VALUES(?1,?2)", true) : NULL;
			d->name_seen = d->name_add ? prepare(d, "UPDATE names SET seen=?2 WHERE id=?1", true) : NULL;
			if (!d->name_seen)
				return false;
		}
		if (def->sums) {
			d->span = prepare(d, "INSERT INTO spans VALUES(?1,1,?2,?2,0) ON CONFLICT(hour) DO UPDATE SET n=n+1,first=min(first,?2),last=max(last,?2)", true);
			d->sum = d->span ? prepare(d, "INSERT INTO sums VALUES(?1,?2,?3,?4) ON CONFLICT(col,hour,val) DO UPDATE SET n=n+?4", true) : NULL;
			if (!d->sum)
				return false;
		}
	}
	if (!run(d, "BEGIN IMMEDIATE"))
		return false;
	d->writing = true;
	if ((def->place == P_FLASH && !count_day(d)) || !make_room(d)) {
		if (d->writing) {
			sqlite3_exec(d->sq, "ROLLBACK", NULL, NULL, NULL);
			d->writing = false;
		}
		return false;
	}
	return true;
}

/* the number of a text in the table names; -1: it failed */
static int64_t name_id(struct db *d, const char *text, size_t len, int64_t row)
{
	struct name_slot *c;
	int64_t id, seen;
	uint32_t h = 2166136261u;
	int rc;

	if (len > NAME_MAX_LEN)
		len = NAME_MAX_LEN;
	for (size_t i = 0; i < len; i++)
		h = (h ^ (unsigned char)text[i]) * 16777619u;
	c = &d->slot[h % SLOTS];
	if (c->text && c->len == len && !memcmp(c->text, text, len) && c->seen + SEEN_STEP >= row)
		return c->id;

	sqlite3_bind_text(d->name_get, 1, text, len, SQLITE_STATIC);
	rc = sqlite3_step(d->name_get);
	id = sqlite3_column_int64(d->name_get, 0);
	seen = sqlite3_column_int64(d->name_get, 1);
	sqlite3_reset(d->name_get);
	if (rc == SQLITE_ROW) {
		if (seen + SEEN_STEP < row) {
			seen = row;
			sqlite3_bind_int64(d->name_seen, 1, id);
			sqlite3_bind_int64(d->name_seen, 2, seen);
			if (!done(d, d->name_seen))
				return -1;
		}
	}
	else if (rc == SQLITE_DONE) {
		seen = row;
		sqlite3_bind_int64(d->name_add, 1, seen);
		sqlite3_bind_text(d->name_add, 2, text, len, SQLITE_STATIC);
		if (!done(d, d->name_add))
			return -1;
		id = sqlite3_last_insert_rowid(d->sq);
	}
	else {
		failed(d, rc);
		return -1;
	}
	free(c->text);
	c->text = malloc(len ? len : 1);
	if (c->text) {
		memcpy(c->text, text, len);
		c->len = len; c->id = id; c->seen = seen;
	}
	return id;
}

static bool add_sum(struct db *d, int col, int64_t hour, int64_t val, int n)
{
	sqlite3_bind_int(d->sum, 1, col);
	sqlite3_bind_int64(d->sum, 2, hour);
	sqlite3_bind_int64(d->sum, 3, val);
	sqlite3_bind_int(d->sum, 4, n);
	return done(d, d->sum);
}

/* a value of the right kind for a column, or an exception */
static bool fits(uc_vm_t *vm, const struct col *c, uc_value_t *v)
{
	uc_type_t t = ucv_type(v);

	if (t == UC_NULL || (c->type == T_INT && t == UC_INTEGER) ||
	    (c->type == T_REAL && (t == UC_INTEGER || t == UC_DOUBLE)) ||
	    ((c->type == T_TEXT || c->type == T_NAME) && t == UC_STRING && ucv_string_length(v) <= TEXT_MAX))
		return true;
	uc_vm_raise_exception(vm, EXCEPTION_TYPE, "cortex.store: %s is %s", c->name, ucv_typename(v));
	return false;
}

/* bind v of column c to ?pos; *val: what is counted, -1 for nothing */
static bool bind_value(struct db *d, sqlite3_stmt *s, int pos, const struct col *c, uc_value_t *v, int64_t row, int64_t *val)
{
	*val = -1;
	if (!v)
		sqlite3_bind_null(s, pos);
	else if (c->type == T_INT)
		sqlite3_bind_int64(s, pos, ucv_int64_get(v));
	else if (c->type == T_REAL)
		sqlite3_bind_double(s, pos, ucv_double_get(v));
	else if (c->type == T_TEXT)
		sqlite3_bind_text(s, pos, ucv_string_get(v), ucv_string_length(v), SQLITE_TRANSIENT);
	else {
		*val = name_id(d, ucv_string_get(v), ucv_string_length(v), row);
		if (*val < 0)
			return false;
		sqlite3_bind_int64(s, pos, *val);
	}
	return true;
}

static uc_value_t *complain(uc_vm_t *vm, struct db *d)
{
	if (!vm->exception.type)
		uc_vm_raise_exception(vm, EXCEPTION_RUNTIME, "cortex.store: %s: %s", d->def->name, d->error ? d->error : "io");
	return NULL;
}

static struct db *this_db(uc_vm_t *vm)
{
	struct db **p = uc_fn_this("cortex.store"), *d = p ? *p : NULL;

	/* after clear(): a new file, when somebody wants one */
	if (d && !d->sq && d->cleared) {
		begin_call(d);
		d->cleared = false;
		if (!connect_db(d)) {
			complain(vm, d);
			return NULL;
		}
	}
	if (!d || !d->sq) {
		uc_vm_raise_exception(vm, EXCEPTION_RUNTIME, "cortex.store: not open");
		return NULL;
	}
	begin_call(d);
	return d;
}

static uc_value_t *db_add(uc_vm_t *vm, size_t nargs)
{
	uc_value_t *list = uc_fn_arg(0), *row, *v;
	struct db *d = this_db(vm);
	int64_t id, t, hour, val[COLS_MAX];
	int tcol, rc;

	if (!d)
		return NULL;
	tcol = find_col(d->def, d->def->time);
	/* all of them are looked at before the first one is written */
	id = d->last;
	for (size_t i = 0; i < ucv_array_length(list) || ucv_type(list) != UC_ARRAY; i++) {
		row = ucv_array_get(list, i);
		v = ucv_object_get(row, "id", NULL);
		if (ucv_type(v) != UC_INTEGER || ucv_int64_get(v) <= id || ucv_int64_get(v) >= ID_MAX) {
			uc_vm_raise_exception(vm, EXCEPTION_TYPE, "cortex.store: a list of rows, their ids rise");
			return NULL;
		}
		id = ucv_int64_get(v);
		ucv_object_foreach(row, key, x) {
			int c = find_col(d->def, key);

			if (c < 0 && strcmp(key, "id")) {
				uc_vm_raise_exception(vm, EXCEPTION_TYPE, "cortex.store: %s has no column %s", d->def->name, key);
				return NULL;
			}
			if (c >= 0 && !fits(vm, &d->def->cols[c], x))
				return NULL;
		}
		v = ucv_object_get(row, d->def->time, NULL);
		t = ucv_int64_get(v);
		if (ucv_type(v) != UC_INTEGER || t < 0 || t >= TIME_MAX) {
			uc_vm_raise_exception(vm, EXCEPTION_TYPE, "cortex.store: a row without its time");
			return NULL;
		}
	}
	if (!start_writing(d))
		return complain(vm, d);

	for (size_t i = 0; i < ucv_array_length(list); i++) {
		row = ucv_array_get(list, i);
		id = ucv_int64_get(ucv_object_get(row, "id", NULL));
		hour = hour_of(ucv_int64_get(ucv_object_get(row, d->def->cols[tcol].name, NULL)));
		sqlite3_bind_int64(d->insert, 1, id);
		for (size_t c = 0; c < d->def->n; c++)
			if (!bind_value(d, d->insert, c + 2, &d->def->cols[c], ucv_object_get(row, d->def->cols[c].name, NULL), id, &val[c]))
				return complain(vm, d);
		rc = sqlite3_step(d->insert);
		sqlite3_reset(d->insert);
		if (rc != SQLITE_DONE) {
			failed(d, rc);
			return complain(vm, d);
		}
		if (d->def->sums) {
			sqlite3_bind_int64(d->span, 1, hour);
			sqlite3_bind_int64(d->span, 2, id);
			if (!done(d, d->span))
				return complain(vm, d);
			for (size_t c = 0; c < d->def->n; c++)
				if (d->def->cols[c].sum && val[c] >= 0 && !add_sum(d, c, hour, val[c], 1))
					return complain(vm, d);
		}
		d->last = id;
	}
	return NULL;
}

static uc_value_t *db_set(uc_vm_t *vm, size_t nargs)
{
	uc_value_t *id = uc_fn_arg(0), *vals = uc_fn_arg(1);
	struct db *d = this_db(vm);
	sqlite3_stmt *s, *u;
	char sql[160];
	int rc;

	if (!d)
		return NULL;
	if (ucv_type(id) != UC_INTEGER || ucv_type(vals) != UC_OBJECT) {
		uc_vm_raise_exception(vm, EXCEPTION_TYPE, "cortex.store: set(id, { column: value })");
		return NULL;
	}
	ucv_object_foreach(vals, k, x) {
		int c = find_col(d->def, k);

		if (c < 0 || !strcmp(k, d->def->time)) {
			uc_vm_raise_exception(vm, EXCEPTION_TYPE, "cortex.store: %s of %s is not for set()", k, d->def->name);
			return NULL;
		}
		if (!fits(vm, &d->def->cols[c], x))
			return NULL;
	}
	if (!start_writing(d))
		return complain(vm, d);
	ucv_object_foreach(vals, k2, x2) {
		int c = find_col(d->def, k2);
		int64_t hour, old, val, row = ucv_int64_get(id);

		snprintf(sql, sizeof(sql), "SELECT \"%s\"/3600,\"%s\" FROM rows WHERE id=?1", d->def->time, d->def->cols[c].name);
		s = prepare(d, sql, false);
		if (!s)
			return complain(vm, d);
		sqlite3_bind_int64(s, 1, row);
		rc = sqlite3_step(s);
		hour = sqlite3_column_int64(s, 0);
		old = sqlite3_column_type(s, 1) == SQLITE_NULL ? -1 : sqlite3_column_int64(s, 1);
		sqlite3_finalize(s);
		if (rc == SQLITE_DONE)
			return NULL;
		if (rc != SQLITE_ROW) {
			failed(d, rc);
			return complain(vm, d);
		}
		snprintf(sql, sizeof(sql), "UPDATE rows SET \"%s\"=?1 WHERE id=?2", d->def->cols[c].name);
		u = prepare(d, sql, false);
		if (!u)
			return complain(vm, d);
		sqlite3_bind_int64(u, 2, row);
		if (!bind_value(d, u, 1, &d->def->cols[c], x2, row, &val))
			return complain(vm, d);
		rc = sqlite3_step(u);
		sqlite3_finalize(u);
		if (rc != SQLITE_DONE) {
			failed(d, rc);
			return complain(vm, d);
		}
		if (d->def->cols[c].sum && old != val)
			if ((old >= 0 && !add_sum(d, c, hour, old, -1)) || (val >= 0 && !add_sum(d, c, hour, val, 1)))
				return complain(vm, d);
	}
	return NULL;
}

static uc_value_t *reason(struct db *d)
{
	return d->error ? ucv_string_new(d->error) : NULL;
}

static uc_value_t *db_flush(uc_vm_t *vm, size_t nargs)
{
	struct db *d = this_db(vm);

	(void)nargs;
	if (!d)
		return NULL;
	if (d->writing) {
		/* never into the folder that a drive was mounted on */
		if (d->mount && (d->error = mounted(d))) {
			sqlite3_exec(d->sq, "ROLLBACK", NULL, NULL, NULL);
			d->writing = false;
		}
		else if (run(d, "COMMIT")) {
			char text[160];

			d->writing = false;
			if (d->checked && stamp_of(d, text))
				note(d, text);
		}
	}
	return reason(d);
}

static uc_value_t *db_clear(uc_vm_t *vm, size_t nargs)
{
	struct db *d = this_db(vm);
	const char *const files[] = { d ? d->journal : NULL, d ? d->bad : NULL, d ? d->path : NULL };

	(void)nargs;
	if (!d)
		return NULL;
	if (d->mount && (d->error = mounted(d)))
		return reason(d);
	shut(d);
	for (size_t i = 0; i < 3; i++)
		if (!gone(files[i]) && !d->error)
			d->error = from_errno(errno);
	d->last = 0;
	d->restarted = false;
	d->cleared = !d->error;
	return reason(d);
}

/* ------------------------------------------------------------------ reading */

struct query {
	sqlite3_str *sql;
	int n;
	struct { enum type type; int64_t i; double r; char *text; size_t len; } b[BINDS_MAX];
	/* what the conditions on id and time alone say; simple: there are no others */
	bool simple;
	int64_t id_ge, id_lt, t_ge, t_lt;
};

static void query_free(struct query *q)
{
	if (!q)
		return;
	for (int i = 0; i < q->n; i++)
		free(q->b[i].text);
	sqlite3_free(sqlite3_str_finish(q->sql));
	free(q);
}

static struct query *query_new(void)
{
	struct query *q = calloc(1, sizeof(*q));

	if (q) {
		q->sql = sqlite3_str_new(NULL);
		q->simple = true;
		q->id_lt = q->t_lt = INT64_MAX;
		q->id_ge = q->t_ge = INT64_MIN;
	}
	return q;
}

static bool wrong(uc_vm_t *vm, const char *what)
{
	uc_vm_raise_exception(vm, EXCEPTION_TYPE, "cortex.store: condition: %s", what);
	return false;
}

/* the value of a condition as the next ?; lower: for has */
static bool put(uc_vm_t *vm, struct query *q, const struct col *c, uc_value_t *v, bool lower)
{
	enum type t = lower ? T_TEXT : c->type == T_NAME ? T_TEXT : c->type;
	char *s;

	if (q->n >= BINDS_MAX)
		return wrong(vm, "too many values");
	q->b[q->n].type = t;
	if (t == T_TEXT) {
		if (ucv_type(v) != UC_STRING || ucv_string_length(v) > TEXT_MAX)
			return wrong(vm, "not a text");
		q->b[q->n].len = ucv_string_length(v);
		s = malloc(q->b[q->n].len + 1);
		if (!s)
			return wrong(vm, "memory");
		memcpy(s, ucv_string_get(v), q->b[q->n].len);
		for (size_t i = 0; lower && i < q->b[q->n].len; i++)
			if (s[i] >= 'A' && s[i] <= 'Z')
				s[i] += 32;
		q->b[q->n].text = s;
	}
	else if (t == T_INT) {
		if (ucv_type(v) != UC_INTEGER)
			return wrong(vm, "not a number");
		q->b[q->n].i = ucv_int64_get(v);
	}
	else {
		if (ucv_type(v) != UC_INTEGER && ucv_type(v) != UC_DOUBLE)
			return wrong(vm, "not a number");
		q->b[q->n].r = ucv_double_get(v);
	}
	sqlite3_str_appendf(q->sql, "?%d", ++q->n);
	return true;
}

static bool condition(uc_vm_t *vm, struct db *d, struct query *q, uc_value_t *o, bool top)
{
	static const struct col ID = { "id", T_INT, false };
	enum { IN, NOT_IN, HAS, HAS_NOT, GE, LT, OPS };
	static const char *const OP[] = { "in", "not_in", "has", "has_not", "ge", "lt" };
	uc_value_t *any = ucv_object_get(o, "any", NULL), *col = ucv_object_get(o, "col", NULL);
	uc_value_t *opv = ucv_object_get(o, "op", NULL), *v = ucv_object_get(o, "v", NULL);
	const struct col *c = NULL;
	size_t n;
	int op = OPS, i;

	if (any) {
		if (!top || ucv_type(any) != UC_ARRAY || col || opv || ucv_object_length(o) != 1)
			return wrong(vm, "any");
		q->simple = false;
		sqlite3_str_appendall(q->sql, "(0");
		for (n = 0; n < ucv_array_length(any); n++) {
			sqlite3_str_appendall(q->sql, " OR ");
			if (!condition(vm, d, q, ucv_array_get(any, n), false))
				return false;
		}
		sqlite3_str_appendall(q->sql, ")");
		return true;
	}

	if (ucv_type(col) == UC_STRING && !strcmp(ucv_string_get(col), "id"))
		c = &ID;
	else if (ucv_type(col) == UC_STRING && (i = find_col(d->def, ucv_string_get(col))) >= 0)
		c = &d->def->cols[i];
	for (i = 0; i < OPS; i++)
		if (ucv_type(opv) == UC_STRING && !strcmp(ucv_string_get(opv), OP[i]))
			op = i;
	n = ucv_array_length(v);
	if (!c || op == OPS || ucv_object_length(o) != 3)
		return wrong(vm, "no such column or operation");
	if (ucv_type(v) != UC_ARRAY || n > VALUES_MAX || (op >= HAS && n != 1))
		return wrong(vm, "its values");

	if (op == GE || op == LT) {
		if (c->type != T_INT && c->type != T_REAL)
			return wrong(vm, "not a number");
		sqlite3_str_appendf(q->sql, "\"%w\"%s", c->name, op == GE ? ">=" : "<");
		if (!put(vm, q, c, ucv_array_get(v, 0), false))
			return false;
		if (top && (c == &ID || !strcmp(c->name, d->def->time))) {
			int64_t x = ucv_int64_get(ucv_array_get(v, 0)), *ge = c == &ID ? &q->id_ge : &q->t_ge, *lt = c == &ID ? &q->id_lt : &q->t_lt;

			if (op == GE && x > *ge) *ge = x;
			if (op == LT && x < *lt) *lt = x;
		}
		else
			q->simple = false;
		return true;
	}

	q->simple = false;
	if (op == NOT_IN || op == HAS_NOT)
		sqlite3_str_appendf(q->sql, "(\"%w\" IS NULL OR NOT ", c->name);
	if (op == IN || op == NOT_IN) {
		sqlite3_str_appendf(q->sql, c->type == T_NAME ? "\"%w\" IN (SELECT id FROM names WHERE text IN (" : "\"%w\" IN (", c->name);
		for (size_t k = 0; k < n; k++) {
			if (k)
				sqlite3_str_appendall(q->sql, ",");
			if (!put(vm, q, c, ucv_array_get(v, k), false))
				return false;
		}
		sqlite3_str_appendall(q->sql, c->type == T_NAME ? "))" : ")");
	}
	else {
		sqlite3_str_appendf(q->sql, c->type == T_NAME ? "\"%w\" IN (SELECT id FROM names WHERE instr(lower(text)," :
			c->type == T_TEXT ? "(0<instr(lower(\"%w\")," : "(0<instr(\"%w\",", c->name);
		if (!put(vm, q, c, ucv_array_get(v, 0), true))
			return false;
		sqlite3_str_appendall(q->sql, "))");
	}
	if (op == NOT_IN || op == HAS_NOT)
		sqlite3_str_appendall(q->sql, ")");
	return true;
}

/* " WHERE ..." of a list of conditions; NULL with an exception */
static struct query *where(uc_vm_t *vm, struct db *d, uc_value_t *list)
{
	struct query *q = query_new();

	if (!q || (list && ucv_type(list) != UC_ARRAY)) {
		wrong(vm, "not a list");
		query_free(q);
		return NULL;
	}
	sqlite3_str_appendall(q->sql, " WHERE 1");
	for (size_t i = 0; i < ucv_array_length(list); i++) {
		sqlite3_str_appendall(q->sql, " AND ");
		if (!condition(vm, d, q, ucv_array_get(list, i), true)) {
			query_free(q);
			return NULL;
		}
	}
	return q;
}

/* "SELECT <what> FROM rows WHERE ... <tail>" with its values. lo, hi: the ids
 * to look at; hour: only that one (-1: any) */
static sqlite3_stmt *ask(struct db *d, struct query *q, const char *what, int64_t lo, int64_t hi, int64_t hour, const char *tail)
{
	char *sql = sqlite3_mprintf("SELECT %s FROM rows%s AND id BETWEEN ?%d AND ?%d AND (?%d<0 OR \"%w\"/3600=?%d)%s", what,
		sqlite3_str_value(q->sql), q->n + 1, q->n + 2, q->n + 3, d->def->time, q->n + 3, tail);
	sqlite3_stmt *s = sql ? prepare(d, sql, false) : NULL;

	sqlite3_free(sql);
	if (!s) {
		if (!d->error)
			d->error = "memory";
		return NULL;
	}
	for (int i = 0; i < q->n; i++) {
		if (q->b[i].type == T_TEXT)
			sqlite3_bind_text(s, i + 1, q->b[i].text, q->b[i].len, SQLITE_STATIC);
		else if (q->b[i].type == T_INT)
			sqlite3_bind_int64(s, i + 1, q->b[i].i);
		else
			sqlite3_bind_double(s, i + 1, q->b[i].r);
	}
	sqlite3_bind_int64(s, q->n + 1, lo);
	sqlite3_bind_int64(s, q->n + 2, hi);
	sqlite3_bind_int64(s, q->n + 3, hour);
	return s;
}

/* the ids that the conditions on id and time leave */
static bool bounds(struct db *d, struct query *q, int64_t *lo, int64_t *hi)
{
	char sql[128];
	int64_t n;

	*lo = q->id_ge > 0 ? q->id_ge : 0;
	*hi = q->id_lt == INT64_MAX ? ID_MAX : q->id_lt - (q->id_lt > INT64_MIN);
	if (!d->def->sums)
		return true;
	if (q->t_ge > 0) {
		n = ID_MAX;
		snprintf(sql, sizeof(sql), "SELECT min(first) FROM spans WHERE hour>=%lld", (long long)hour_of(q->t_ge));
		if (!number(d, sql, &n))
			return false;
		if (n > *lo) *lo = n;
	}
	if (q->t_lt < TIME_MAX) {
		n = -1;
		snprintf(sql, sizeof(sql), "SELECT max(last) FROM spans WHERE hour<=%lld", (long long)hour_of(q->t_lt < 0 ? 0 : q->t_lt));
		if (!number(d, sql, &n))
			return false;
		if (n < *hi) *hi = n;
	}
	return true;
}

/* -- counting -- */

struct group {
	int col;
	const char *name;
	uc_value_t *where;
	char *key;				/* the conditions as text, to find the same ones */
	struct query *q;
	bool ready;
	struct { int64_t val, n; } *slot;
	size_t size, used;
	int64_t rest;
};

static bool grow(struct group *g)
{
	size_t size = g->size ? g->size * 2 : 64;
	__typeof__(g->slot) old = g->slot, new = calloc(size, sizeof(*new));

	if (!new)
		return false;
	for (size_t i = 0; i < g->size; i++)
		if (old[i].n) {
			size_t k = ((uint64_t)old[i].val * 0x9e3779b97f4a7c15ULL >> 32) & (size - 1);

			while (new[k].n)
				k = (k + 1) & (size - 1);
			new[k] = old[i];
		}
	free(old);
	g->slot = new;
	g->size = size;
	return true;
}

static bool count(struct group *g, int64_t val, int64_t n)
{
	size_t k;

	if (n <= 0)
		return true;
	if (g->used * 4 >= g->size * 3 && !grow(g))
		return false;
	k = ((uint64_t)val * 0x9e3779b97f4a7c15ULL >> 32) & (g->size - 1);
	while (g->slot[k].n && g->slot[k].val != val)
		k = (k + 1) & (g->size - 1);
	if (!g->slot[k].n) {
		/* a file from a stranger may have any number of them */
		if (g->used >= GROUP_MAX) {
			g->rest += n;
			return true;
		}
		g->used++;
		g->slot[k].val = val;
	}
	g->slot[k].n += n;
	return true;
}

/* all rows that q leaves (of one hour) into the n groups */
static bool scan(struct db *d, struct query *q, struct group **g, int n, int64_t lo, int64_t hi, int64_t hour)
{
	sqlite3_str *w = sqlite3_str_new(NULL);
	sqlite3_stmt *s;
	char *what;
	int rc;

	for (int i = 0; i < n; i++)
		sqlite3_str_appendf(w, "%s\"%w\"", i ? "," : "", d->def->cols[g[i]->col].name);
	what = sqlite3_str_finish(w);
	s = what ? ask(d, q, what, lo, hi, hour, "") : NULL;
	sqlite3_free(what);
	if (!s)
		return false;
	while ((rc = sqlite3_step(s)) == SQLITE_ROW)
		for (int i = 0; i < n; i++)
			if (sqlite3_column_type(s, i) != SQLITE_NULL && !count(g[i], sqlite3_column_int64(s, i), 1)) {
				sqlite3_finalize(s);
				d->error = "memory";
				return false;
			}
	sqlite3_finalize(s);
	return rc == SQLITE_DONE || failed(d, rc);
}

/* conditions on id and time alone: whole hours from the sums, only the rest row
 * by row. g: n groups, or none and only *total */
static bool by_hours(struct db *d, struct query *q, struct group **g, int n, int64_t *total)
{
	sqlite3_stmt *s = prepare(d, "SELECT hour,n,first,last,cut FROM spans WHERE hour BETWEEN ?1 AND ?2 ORDER BY hour", false), *v = NULL;
	int64_t lo = q->id_ge, hi = q->id_lt;
	int rc;

	if (!s)
		return false;
	sqlite3_bind_int64(s, 1, hour_of(q->t_ge < 0 ? 0 : q->t_ge));
	sqlite3_bind_int64(s, 2, hour_of(q->t_lt > TIME_MAX ? TIME_MAX : q->t_lt < 0 ? 0 : q->t_lt));
	if (n && !(v = prepare(d, "SELECT val,n FROM sums WHERE col=?1 AND hour=?2", false)))
		return false;
	while ((rc = sqlite3_step(s)) == SQLITE_ROW) {
		int64_t h = sqlite3_column_int64(s, 0), first = sqlite3_column_int64(s, 2), last = sqlite3_column_int64(s, 3);

		if (first >= hi || last < lo)
			continue;
		if (h * HOUR < q->t_ge || (h + 1) * HOUR > q->t_lt || last >= hi || first < lo || (n && sqlite3_column_int(s, 4))) {
			if (n && !scan(d, q, g, n, first, last, h))
				return false;
			if (total) {
				sqlite3_stmt *c = ask(d, q, "count(*)", first, last, h, "");

				if (!c)
					return false;
				rc = sqlite3_step(c);
				*total += sqlite3_column_int64(c, 0);
				sqlite3_finalize(c);
				if (rc != SQLITE_ROW)
					return failed(d, rc);
			}
			continue;
		}
		if (total)
			*total += sqlite3_column_int64(s, 1);
		for (int i = 0; i < n; i++) {
			sqlite3_bind_int(v, 1, g[i]->col);
			sqlite3_bind_int64(v, 2, h);
			while ((rc = sqlite3_step(v)) == SQLITE_ROW)
				if (!count(g[i], sqlite3_column_int64(v, 0), sqlite3_column_int64(v, 1))) {
					d->error = "memory";
					return false;
				}
			sqlite3_reset(v);
			if (rc != SQLITE_DONE)
				return failed(d, rc);
		}
	}
	if (rc != SQLITE_DONE)
		return failed(d, rc);
	sqlite3_finalize(s);
	sqlite3_finalize(v);
	return true;
}

/* the text with this number, or NULL */
static uc_value_t *name_text(struct db *d, int64_t id)
{
	uc_value_t *r = NULL;
	int rc;

	if (!d->sq || d->error)
		return NULL;
	if (!d->name_text && !(d->name_text = prepare(d, "SELECT text FROM names WHERE id=?1", true)))
		return NULL;
	sqlite3_bind_int64(d->name_text, 1, id);
	rc = sqlite3_step(d->name_text);
	if (rc == SQLITE_ROW) {
		const char *t = (const char *)sqlite3_column_text(d->name_text, 0);

		r = t ? ucv_string_new_length(t, sqlite3_column_bytes(d->name_text, 0)) : NULL;
	}
	sqlite3_reset(d->name_text);
	if (rc != SQLITE_ROW && rc != SQLITE_DONE)
		failed(d, rc);
	return r;
}

static int by_count(const void *a, const void *b)
{
	const int64_t *x = a, *y = b;

	return x[1] != y[1] ? (x[1] < y[1] ? 1 : -1) : x[0] < y[0] ? -1 : x[0] > y[0];
}

static uc_value_t *group_result(uc_vm_t *vm, struct db *d, struct group *g, size_t top)
{
	uc_value_t *o = ucv_object_new(vm), *t;
	size_t n = 0;
	char num[24];

	for (size_t i = 0; i < g->size; i++)
		if (g->slot[i].n)
			g->slot[n++] = g->slot[i];
	if (n)
		qsort(g->slot, n, sizeof(*g->slot), by_count);
	for (size_t i = 0; i < n; i++) {
		if (i >= top) {
			g->rest += g->slot[i].n;
			continue;
		}
		if (d->def->cols[g->col].type == T_NAME) {
			t = name_text(d, g->slot[i].val);
			if (!t) {
				/* a name that the file lost */
				g->rest += g->slot[i].n;
				continue;
			}
			ucv_object_add(o, ucv_string_get(t), ucv_int64_new(g->slot[i].n));
			ucv_put(t);
		}
		else {
			snprintf(num, sizeof(num), "%lld", (long long)g->slot[i].val);
			ucv_object_add(o, num, ucv_int64_new(g->slot[i].n));
		}
	}
	g->size = 0;
	if (g->rest)
		ucv_object_add(o, "_rest", ucv_int64_new(g->rest));
	return o;
}

static uc_value_t *db_groups(uc_vm_t *vm, size_t nargs)
{
	uc_value_t *list = uc_fn_arg(0), *top = uc_fn_arg(1), *o, *out = NULL;
	struct db *d = this_db(vm);
	size_t n = ucv_array_length(list);
	struct group *g;
	bool ok = true;

	if (!d)
		return NULL;
	if (ucv_type(list) != UC_ARRAY || n > 2 * COLS_MAX || ucv_type(top) != UC_INTEGER || ucv_int64_get(top) < 0) {
		wrong(vm, "groups([ { name, col, where } ], top)");
		return NULL;
	}
	g = calloc(n ? n : 1, sizeof(*g));
	for (size_t i = 0; g && i < n && ok; i++) {
		uc_value_t *c, *name;

		o = ucv_array_get(list, i);
		c = ucv_object_get(o, "col", NULL);
		name = ucv_object_get(o, "name", NULL);
		g[i].where = ucv_object_get(o, "where", NULL);
		g[i].col = ucv_type(c) == UC_STRING ? find_col(d->def, ucv_string_get(c)) : -1;
		if (ucv_type(name) != UC_STRING || g[i].col < 0 || (d->def->cols[g[i].col].type != T_NAME && d->def->cols[g[i].col].type != T_INT))
			ok = wrong(vm, "no such list");
		else if (!(g[i].q = where(vm, d, g[i].where)))
			ok = false;
		else
			g[i].key = ucv_to_jsonstring(vm, g[i].where);
	}
	for (size_t i = 0; g && i < n && ok; i++) {
		struct group *some[2 * COLS_MAX], *all[2 * COLS_MAX];
		int sums = 0, rows = 0;
		int64_t lo, hi;

		if (g[i].ready)
			continue;
		for (size_t k = i; k < n; k++) {
			if (g[k].ready || !g[i].key || !g[k].key || strcmp(g[i].key, g[k].key))
				continue;
			g[k].ready = true;
			if (g[i].q->simple && d->def->sums && d->def->cols[g[k].col].sum)
				some[sums++] = &g[k];
			else
				all[rows++] = &g[k];
		}
		if (sums)
			ok = by_hours(d, g[i].q, some, sums, NULL);
		if (ok && rows)
			ok = bounds(d, g[i].q, &lo, &hi) && scan(d, g[i].q, all, rows, lo, hi, -1);
	}
	if (g && ok) {
		out = ucv_object_new(vm);
		for (size_t i = 0; i < n && !d->error; i++) {
			uc_value_t *name = ucv_object_get(ucv_array_get(list, i), "name", NULL);

			ucv_object_add(out, ucv_string_get(name), group_result(vm, d, &g[i], ucv_int64_get(top)));
		}
		if (d->error) {
			ucv_put(out);
			out = NULL;
		}
	}
	for (size_t i = 0; g && i < n; i++) {
		free(g[i].key);
		free(g[i].slot);
		query_free(g[i].q);
	}
	free(g);
	return out ? out : complain(vm, d);
}

static uc_value_t *db_total(uc_vm_t *vm, size_t nargs)
{
	struct db *d = this_db(vm);
	struct query *q = d ? where(vm, d, uc_fn_arg(0)) : NULL;
	int64_t n = 0, lo, hi;
	sqlite3_stmt *s;
	bool ok;
	int rc;

	if (!q)
		return NULL;
	if (q->simple && d->def->sums)
		ok = by_hours(d, q, NULL, 0, &n);
	else if ((ok = bounds(d, q, &lo, &hi) && (s = ask(d, q, "count(*)", lo, hi, -1, "")))) {
		rc = sqlite3_step(s);
		n = sqlite3_column_int64(s, 0);
		sqlite3_finalize(s);
		ok = rc == SQLITE_ROW || failed(d, rc);
	}
	query_free(q);
	return ok ? ucv_int64_new(n) : complain(vm, d);
}

static uc_value_t *db_find(uc_vm_t *vm, size_t nargs)
{
	uc_value_t *limit = uc_fn_arg(1), *out, *row, *v;
	struct db *d = this_db(vm);
	struct query *q;
	sqlite3_stmt *s = NULL;
	sqlite3_str *w;
	char *what, tail[64];
	int64_t lo, hi;
	int rc = SQLITE_DONE;

	if (!d)
		return NULL;
	if (ucv_type(limit) != UC_INTEGER || ucv_int64_get(limit) < 0 || ucv_int64_get(limit) > 10000) {
		wrong(vm, "find(where, limit): 0 to 10000 rows");
		return NULL;
	}
	q = where(vm, d, uc_fn_arg(0));
	if (!q)
		return NULL;
	w = sqlite3_str_new(NULL);
	sqlite3_str_appendall(w, "id");
	for (size_t i = 0; i < d->def->n; i++)
		sqlite3_str_appendf(w, ",\"%w\"", d->def->cols[i].name);
	what = sqlite3_str_finish(w);
	snprintf(tail, sizeof(tail), " ORDER BY id DESC LIMIT %lld", (long long)ucv_int64_get(limit));
	if (what && bounds(d, q, &lo, &hi))
		s = ask(d, q, what, lo, hi, -1, tail);
	sqlite3_free(what);
	if (!s) {
		query_free(q);
		return complain(vm, d);
	}
	out = ucv_array_new(vm);
	while (!d->error && (rc = sqlite3_step(s)) == SQLITE_ROW) {
		row = ucv_object_new(vm);
		ucv_object_add(row, "id", ucv_int64_new(sqlite3_column_int64(s, 0)));
		for (size_t i = 0; i < d->def->n && !d->error; i++) {
			int k = i + 1;

			v = NULL;
			if (sqlite3_column_type(s, k) != SQLITE_NULL)
				switch (d->def->cols[i].type) {
				case T_INT: v = ucv_int64_new(sqlite3_column_int64(s, k)); break;
				case T_REAL: v = ucv_double_new(sqlite3_column_double(s, k)); break;
				case T_TEXT: {
					const char *t = (const char *)sqlite3_column_text(s, k);

					v = t ? ucv_string_new_length(t, sqlite3_column_bytes(s, k)) : NULL;
					break;
				}
				case T_NAME: v = name_text(d, sqlite3_column_int64(s, k)); break;
				}
			ucv_object_add(row, d->def->cols[i].name, v);
		}
		ucv_array_push(out, row);
	}
	if (d->sq && !d->error)
		sqlite3_finalize(s);
	query_free(q);
	if (!d->error && rc != SQLITE_DONE)
		failed(d, rc);
	if (d->error) {
		ucv_put(out);
		return complain(vm, d);
	}
	return out;
}

static uc_value_t *db_info(uc_vm_t *vm, size_t nargs)
{
	struct db *d = this_db(vm);
	int64_t last = -1, first = -1, newest = -1, rows = 0;
	uc_value_t *o;
	char sql[128];

	(void)nargs;
	if (!d)
		return NULL;
	if (!number(d, "SELECT max(id) FROM rows", &last) ||
	    !number(d, d->def->sums ? "SELECT sum(n) FROM spans" : "SELECT count(*) FROM rows", &rows))
		return complain(vm, d);
	if (last >= 0) {
		snprintf(sql, sizeof(sql), "SELECT \"%s\" FROM rows ORDER BY id LIMIT 1", d->def->time);
		if (!number(d, sql, &first))
			return complain(vm, d);
		snprintf(sql, sizeof(sql), "SELECT \"%s\" FROM rows ORDER BY id DESC LIMIT 1", d->def->time);
		if (!number(d, sql, &newest))
			return complain(vm, d);
	}
	o = ucv_object_new(vm);
	ucv_object_add(o, "last_id", last >= 0 ? ucv_int64_new(last) : NULL);
	ucv_object_add(o, "oldest", first >= 0 ? ucv_int64_new(first) : NULL);
	ucv_object_add(o, "newest", newest >= 0 ? ucv_int64_new(newest) : NULL);
	ucv_object_add(o, "rows", ucv_int64_new(rows));
	ucv_object_add(o, "bytes", ucv_int64_new(size_of(d->path) + size_of(d->journal) + size_of(d->bad)));
	ucv_object_add(o, "restarted", ucv_boolean_new(d->restarted));
	return o;
}

static uc_value_t *db_error(uc_vm_t *vm, size_t nargs)
{
	struct db **p = uc_fn_this("cortex.store");

	(void)nargs;
	return p && *p ? reason(*p) : NULL;
}

static uc_value_t *db_close(uc_vm_t *vm, size_t nargs)
{
	struct db **p = uc_fn_this("cortex.store");

	(void)nargs;
	if (p && *p) {
		shut(*p);
		(*p)->cleared = false;
	}
	return ucv_boolean_new(true);
}

static uc_value_t *store_error(uc_vm_t *vm, size_t nargs)
{
	(void)vm; (void)nargs;
	return open_error ? ucv_string_new(open_error) : NULL;
}

static const uc_function_list_t db_fns[] = {
	{ "info", db_info }, { "add", db_add }, { "set", db_set }, { "flush", db_flush },
	{ "find", db_find }, { "total", db_total }, { "groups", db_groups },
	{ "clear", db_clear }, { "error", db_error }, { "close", db_close },
};

static const uc_function_list_t store_fns[] = {
	{ "open", store_open }, { "error", store_error },
};

void uc_module_init(uc_vm_t *vm, uc_value_t *scope)
{
	sqlite3_hard_heap_limit64(HEAP_MAX);
	uc_function_list_register(scope, store_fns);
	db_type = uc_type_declare(vm, "cortex.store", db_fns, free_db);
}
