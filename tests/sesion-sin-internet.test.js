// Sin internet la dueña tiene que poder entrar a Roma Finanzas (promesa de la app, sobre todo en la APK):
// la sesión guardada no se borra a las 12 h ni cuando su token caduca; solo pasados los 30 días de gracia.
// Con red, el servidor sigue decidiendo (ver sesion-rechazada.test.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const fuente = fs.readFileSync(path.join(__dirname, '..', 'utils', 'supabase.js'), 'utf8');
const constante = fuente.match(/const ROMA_OFFLINE_GRACE_DAYS = (\d+);/);
assert.ok(constante, 'falta ROMA_OFFLINE_GRACE_DAYS');

function leer(sesion) {
    const desde = fuente.indexOf('function readRomaSession(');
    const hasta = fuente.indexOf('async function loadRservasRomaBusinessData(');
    assert.ok(desde !== -1 && hasta > desde);
    const almacen = new Map();
    if (sesion) almacen.set('k', JSON.stringify({ backendMode: 'm', projectRef: 'r', ...sesion }));
    const ctx = {
        window: { localStorage: { getItem: (k) => (almacen.has(k) ? almacen.get(k) : null), setItem: (k, v) => almacen.set(k, v), removeItem: (k) => almacen.delete(k) } },
        ROMA_SESSION_KEY: 'k', ROMA_LEGACY_SESSION_KEY: 'old', ROMA_BACKEND_MODE: 'm', ROMA_PROJECT_REF: 'r',
        ROMA_SESSION_HOURS: 12, ROMA_OFFLINE_GRACE_DAYS: Number(constante[1])
    };
    vm.createContext(ctx);
    vm.runInContext(fuente.slice(desde, hasta) + '\nglobalThis.leer = readRomaSession;', ctx);
    return { sesion: ctx.leer(), guardada: almacen.has('k') };
}
const hace = (horas) => Date.now() - horas * 3600 * 1000;

test('sesión reciente: se devuelve', () => assert.ok(leer({ loginTime: hace(1) }).sesion));
test('pasadas 12 h sigue disponible (la dueña no tiene internet)', () => {
    const r = leer({ loginTime: hace(40) });
    assert.ok(r.sesion && r.guardada);
});
test('token caducado: sigue guardada para entrar sin internet', () => {
    const r = leer({ loginTime: hace(5), expiresAt: new Date(hace(1)).toISOString() });
    assert.ok(r.sesion && r.guardada);
});
test('pasados los 30 días de gracia se borra', () => {
    const r = leer({ loginTime: hace(24 * 31) });
    assert.equal(r.sesion, null); assert.equal(r.guardada, false);
});
test('sin loginTime se borra', () => assert.equal(leer({}).sesion, null));
