-- Aplicar solo a la D1 piloto de sanfernando, una vez inicializada.
CREATE TABLE IF NOT EXISTS piloto (
 id INTEGER PRIMARY KEY CHECK(id=1),
 oficina TEXT NOT NULL, estacion TEXT NOT NULL,
 validado INTEGER NOT NULL DEFAULT 0, lote TEXT, pausado_hasta INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO piloto(id,oficina,estacion) VALUES(1,'sanfernando','7628e209-3267-4fff-bf99-7255e109a9fc');
SELECT oficina,estacion FROM piloto WHERE id=1;
CREATE TABLE IF NOT EXISTS sesiones_revocadas (
 sid TEXT PRIMARY KEY, exp INTEGER NOT NULL
);
