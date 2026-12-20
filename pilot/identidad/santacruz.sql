-- Aplicar solo a la D1 piloto de santacruz, una vez inicializada.
CREATE TABLE IF NOT EXISTS piloto (
 id INTEGER PRIMARY KEY CHECK(id=1),
 oficina TEXT NOT NULL, estacion TEXT NOT NULL,
 validado INTEGER NOT NULL DEFAULT 0, lote TEXT, pausado_hasta INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO piloto(id,oficina,estacion) VALUES(1,'santacruz','23b9fd59-ce00-447d-bdd8-6e6f43f8f63a');
SELECT oficina,estacion FROM piloto WHERE id=1;
