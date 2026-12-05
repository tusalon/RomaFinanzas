// Anotar sin internet: nada de lo guardado en el teléfono se puede perder (25-11-2026).
// Antes, al arrancar, el estado vacío pisaba lo guardado y la cola de cambios sin subir.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const store = fs.readFileSync(path.join(__dirname, '..', 'utils', 'store.js'), 'utf8');

function cola() {
    const desde = store.indexOf('function mergePendingItem(');
    const hasta = store.indexOf('function preserveLocalUnsyncedCollection(');
    assert.ok(desde !== -1 && hasta > desde);
    const ctx = {};
    vm.createContext(ctx);
    vm.runInContext(store.slice(desde, hasta) + '\nglobalThis.unir = mergePendingItem;', ctx);
    return (items) => Array.from(items.reduce((pendientes, item) => ctx.unir(pendientes, item), []), (i) => `${i.type}:${i.id}`);
}

test('volver a guardar un cambio no lo manda al final: el producto sube antes que su movimiento', () => {
    assert.deepEqual(cola()([
        { type: 'material', id: 'm1' },
        { type: 'inventoryMovement', id: 'v1' },
        { type: 'material', id: 'm1' }
    ]), ['material:m1', 'inventoryMovement:v1']);
});

test('borrar un cobro sin subir quita su guardado y deja solo el borrado', () => {
    assert.deepEqual(cola()([{ type: 'income', id: 'i1' }, { type: 'deleteIncome', id: 'i1' }]), ['deleteIncome:i1']);
});

test('al activarse, cada service worker borra solo sus propias cachés', async () => {
    const borradas = [];
    const oyentes = {};
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8'), {
        self: { addEventListener: (tipo, fn) => { oyentes[tipo] = fn; }, clients: { claim() {} } },
        caches: {
            keys: async () => ['roma-finanzas-2.5.2', 'roma-finanzas-__ROMA_APP_VERSION__', 'rservasroma-v215'],
            delete: async (nombre) => borradas.push(nombre)
        }
    });
    let listo;
    oyentes.activate({ waitUntil: (promesa) => { listo = promesa; } });
    await listo;
    assert.deepEqual(borradas, ['roma-finanzas-2.5.2']);
});

test('el estado de arranque no se guarda encima de lo del teléfono', () => {
    assert.match(store, /if \(state\.hydrated && state\.business\?\.id\)/);
    assert.match(store, /hydrated: true/);
});

test('con localStorage lleno igual se guarda la copia de IndexedDB, y la vieja no manda al abrir', () => {
    const efecto = store.slice(store.indexOf('Solo se guarda lo que ya se cargo del negocio'));
    const indexed = efecto.indexOf('saveFinanceStateToIndexedDb(');
    const local = efecto.indexOf('window.localStorage.setItem(clave');
    assert.ok(indexed !== -1 && local !== -1 && indexed < local, 'IndexedDB tiene que ir antes que localStorage');
    assert.match(efecto.slice(local, local + 900), /removeItem\(clave\)/, 'si localStorage falla, se quita su copia vieja');
});
