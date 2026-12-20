-- Aplicar solo a la D1 piloto de curico, una vez inicializada.
CREATE TABLE IF NOT EXISTS piloto (
 id INTEGER PRIMARY KEY CHECK(id=1),
 oficina TEXT NOT NULL, estacion TEXT NOT NULL,
 validado INTEGER NOT NULL DEFAULT 0, lote TEXT, pausado_hasta INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO piloto(id,oficina,estacion) VALUES(1,'curico','81153994-0f99-48c7-8bf8-fc1d7ecc2fc0');
SELECT oficina,estacion FROM piloto WHERE id=1;
