// Parseo del extracto de Galicia: lo que importa acá es el saldo de cierre.
// La columna Saldo es acumulada, así que el saldo de la cuenta es el de la
// última fila. La trampa: la última fila puede ser un movimiento "Pendiente"
// (un echeq que se debita al día siguiente), y esa plata todavía no salió.
const test = require("node:test");
const assert = require("node:assert/strict");
const { parsearGalicia } = require("../lib/bancos");

const COLS = ["fecha", "desc", "origen", "deb", "cred", "grupo", "concepto", "terminal",
  "obs", "comp", "ley1", "ley2", "ley3", "ley4", "tipo", "saldo"];

const HEADER = '﻿"Fecha";"Descripción";"Origen";"Débitos";"Créditos";"Grupo de Conceptos";' +
  '"Concepto";"Número de Terminal";"Observaciones Cliente";"Número de Comprobante";' +
  '"Leyendas Adicionales1";"Leyendas Adicionales2";"Leyendas Adicionales3";' +
  '"Leyendas Adicionales4";"Tipo de Movimiento";"Saldo"';

// Arma una fila con el mismo formato del export de Galicia Office:
// todos los campos entre comillas, separados por ; y con ; al final.
function fila(campos) {
  const v = { deb: "0", cred: "0", tipo: "Imputado", ...campos };
  return COLS.map(c => `"${v[c] ?? ""}"`).join(";") + ";";
}

// Extracto de ejemplo con la forma del caso real del 25/11/2026: una
// transferencia grande que entra y un echeq pendiente que la consume.
function extracto({ conTipo = true, pendiente = true } = {}) {
  const quitar = l => conTipo ? l : l.split(";").filter((_, i) => i !== 14).join(";");
  const filas = [
    fila({ fecha: "01/10/2026", desc: "Deb. Autom. De Serv.", deb: "1000,00", comp: "3524723", ley1: "GALICIASEGUROS2", saldo: "9000,00" }),
    fila({ fecha: "02/10/2026", desc: "Credito Transferencia Coelsa", cred: "5000,00", ley1: "TUSSY SA", ley2: "30718039947", saldo: "14000,00" }),
    fila({ fecha: "03/10/2026", desc: "Trf Inmed Proveed", deb: "2000,00", comp: "62663560", ley1: "La Roca Srl", ley2: "33711419689", saldo: "12000,00" }),
  ];
  if (pendiente) filas.push(fila({ fecha: "04/10/2026", desc: "Echeq 48 Hs. Nro.       64", deb: "7000,00", comp: "64", tipo: "Pendiente", saldo: "5000,00" }));
  // El export trae una línea vacía después del header
  return [conTipo ? HEADER : quitar(HEADER), "", ...filas.map(quitar)].join("\r\n");
}

test("el saldo de cierre es el del último movimiento imputado, no el de la fila pendiente", () => {
  const { saldo } = parsearGalicia(extracto());
  assert.deepEqual(saldo, { cuenta: "galicia", fecha: "2026-10-03", saldo: 12000 });
});

test("los movimientos pendientes no entran en filas", () => {
  const { filas } = parsearGalicia(extracto());
  assert.equal(filas.length, 3);
  assert.ok(!filas.some(f => /echeq/i.test(f.descripcion)), "el echeq pendiente no debería estar en filas");
});

test("los movimientos pendientes se devuelven aparte para poder avisarlos", () => {
  const { pendientes } = parsearGalicia(extracto());
  assert.equal(pendientes.length, 1);
  assert.equal(pendientes[0].fecha, "2026-10-04");
  assert.equal(pendientes[0].monto, -7000);
  assert.equal(pendientes[0].saldo, 5000);
  assert.match(pendientes[0].descripcion, /Echeq/);
});

test("sin filas pendientes, pendientes viene vacío y el saldo es el de la última fila", () => {
  const { filas, saldo, pendientes } = parsearGalicia(extracto({ pendiente: false }));
  assert.equal(filas.length, 3);
  assert.deepEqual(pendientes, []);
  assert.deepEqual(saldo, { cuenta: "galicia", fecha: "2026-10-03", saldo: 12000 });
});

test("un extracto sin columna Tipo de Movimiento sigue funcionando igual", () => {
  const { filas, saldo, pendientes } = parsearGalicia(extracto({ conTipo: false }));
  assert.equal(filas.length, 4);
  assert.deepEqual(pendientes, []);
  assert.deepEqual(saldo, { cuenta: "galicia", fecha: "2026-10-04", saldo: 5000 });
});

test("las filas imputadas conservan su id, para que recargar el extracto no duplique", () => {
  const a = parsearGalicia(extracto());
  const b = parsearGalicia(extracto());
  assert.deepEqual(a.filas.map(f => f.id), b.filas.map(f => f.id));
  assert.equal(a.filas[2].id, "galicia|2026-10-03|12000,00|-2000");
});
