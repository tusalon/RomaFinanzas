// Un choque de version ya no atasca la cola: se reintenta una vez sin version
// y gana lo anotado en este telefono. Ejecuta el codigo real de utils/store.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const store = fs.readFileSync(path.join(__dirname, '..', 'utils', 'store.js'), 'utf8').replace(/\r\n/g, '\n');

function cargar() {
    const desde = store.indexOf('async function subirConReintento(');
    const hasta = store.indexOf('\n}\n', desde) + 3;
    assert.ok(desde !== -1 && hasta > desde, 'no encontre subirConReintento en utils/store.js');
    const ctx = {};
    vm.createContext(ctx);
    vm.runInContext(`${store.slice(desde, hasta)}\nthis.subir = subirConReintento;`, ctx);
    return ctx.subir;
}

test('choque de version: reintenta una vez sin version y sube', async () => {
    const llamadas = [];
    const guardar = async (negocio, registro) => {
        llamadas.push(registro.version);
        if (registro.version) throw new Error('Este registro cambió en otro dispositivo. Sincroniza antes de volver a guardar.');
        return { version: 7 };
    };
    const r = await cargar()(guardar, 'negocio', { id: 'c1', version: 3, amount: 100 });
    assert.equal(r.version, 7);
    assert.deepEqual(llamadas, [3, null]);
});

test('otros errores no se reintentan: la red caida sigue dejando el cambio en la cola', async () => {
    let veces = 0;
    const guardar = async () => { veces += 1; throw new Error('Failed to fetch'); };
    await assert.rejects(cargar()(guardar, 'negocio', { id: 'c1', version: 3 }), /Failed to fetch/);
    assert.equal(veces, 1);
});
