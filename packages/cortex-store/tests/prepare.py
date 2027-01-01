# prepare.py OUR_FILE DIR: files for test.uc that look like ours and are not
import shutil, sqlite3, sys
src, out = sys.argv[1:]
MORE = {
    'a-view': 'CREATE VIEW v AS SELECT 1',
    'a-trigger': 'CREATE TRIGGER t AFTER INSERT ON rows BEGIN DELETE FROM names; END',
    'an-index': 'CREATE INDEX i ON rows(dport)',
    'a-virtual-table': None,
    'another-id': 'PRAGMA application_id=1',
    'a-column-more': 'ALTER TABLE rows ADD COLUMN x INTEGER',
    'huge-id': 'INSERT INTO rows(id,start) VALUES(9223372036854775807,1)',
}
for name, sql in MORE.items():
    f = f'{out}/{name}.db'
    shutil.copy(src, f)
    db = sqlite3.connect(f)
    if sql:
        db.execute(sql)
    else:
        db.execute('PRAGMA writable_schema=ON')
        db.execute("INSERT INTO sqlite_schema VALUES('table','x','x',0,'CREATE VIRTUAL TABLE x USING fts5(y)')")
    db.commit()
    db.close()
db = sqlite3.connect(f'{out}/another-program.db')
db.execute('CREATE TABLE photos(id INTEGER PRIMARY KEY, name TEXT)')
db.commit()
