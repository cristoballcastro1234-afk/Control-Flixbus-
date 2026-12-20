-- Aplicar solo a la D1 piloto de rancagua, una vez inicializada.
CREATE TABLE IF NOT EXISTS piloto (
 id INTEGER PRIMARY KEY CHECK(id=1),
 oficina TEXT NOT NULL, estacion TEXT NOT NULL,
 validado INTEGER NOT NULL DEFAULT 0, lote TEXT, pausado_hasta INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO piloto(id,oficina,estacion) VALUES(1,'rancagua','9c7426d7-3d58-43aa-a839-c406e53be5e9');
SELECT oficina,estacion FROM piloto WHERE id=1;
