// Las citas de la agenda descuentan su material (desde el 06-12-2026), una
// sola vez cada una. Ejecuta el codigo real de utils/store.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { toNumber } = require('../utils/finance.js');

const store = fs.readFileSync(path.join(__dirname, '..', 'utils', 'store.js'), 'utf8').replace(/\r\n/g, '\n');

function cargar(hoy) {
    const desde = store.indexOf('function planIncomeInventory(');
    const inicioUltima = store.indexOf('function materialesConOtroStock(');
    const hasta = store.indexOf('\n}\n', inicioUltima) + 3;
    assert.ok(desde !== -1 && inicioUltima > desde && hasta > inicioUltima, 'no encontre el bloque en utils/store.js');
    const ctx = {
        toNumber,
        getTodayKey: () => hoy,
        // La misma regla que utils/supabase.js: la ficha del servicio vigente en esa fecha.
        getApplicableCostSheet: (serviceId, date, sheets) => sheets
            .filter((s) => String(s.serviceId) === String(serviceId) && s.effectiveFrom <= date)
            .sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom))[0] || null
    };
    vm.createContext(ctx);
    vm.runInContext(`${store.slice(desde, hasta)}\nthis.plan = planMaterialDeCitas;`, ctx);
    // Lo que sale del contexto se pasa por JSON: deepEqual no da por iguales
    // los objetos creados en otro contexto de Node.
    return (state) => JSON.parse(JSON.stringify(ctx.plan(state)));
}

const base = {
    materials: [
        { id: 'esmalte', uses: 50, stock: 2 },
        { id: 'sin-stock', uses: 10, stock: 0 }
    ],
    costSheets: [{
        id: 'f1',
        serviceId: 'mani',
        effectiveFrom: '2026-11-01',
        materialUsages: [{ materialId: 'esmalte', quantity: 5 }, { materialId: 'sin-stock', quantity: 1 }]
    }],
    inventoryMovements: []
};

test('cada cita nueva de la agenda descuenta su material; lo de antes y lo manual no', () => {
    const plan = cargar('2026-12-07')({
        ...base,
        incomeEntries: [
            { id: 'reserva_1', source: 'reserva', serviceId: 'mani', date: '2026-12-06' },
            { id: 'reserva_2', source: 'reserva', serviceId: 'mani', date: '2026-12-07' },
            { id: 'reserva_vieja', source: 'reserva', serviceId: 'mani', date: '2026-12-05' },
            { id: 'manual', source: 'manual', serviceId: 'mani', date: '2026-12-07' },
            { id: 'reserva_otro', source: 'reserva', serviceId: 'pelo', date: '2026-12-07' },
            { id: 'reserva_futura', source: 'reserva', serviceId: 'mani', date: '2026-12-09' }
        ]
    });
    assert.deepEqual(plan.nuevos.map((m) => [m.id, Number(m.quantity.toFixed(4))]), [
        ['inv_reserva_1_esmalte', -0.1],
        ['inv_reserva_2_esmalte', -0.1]
    ], '5 usos de 50 por envase = 0,1 envase por cita; sin stock no se descuenta');
    assert.equal(plan.cambiados.length, 1);
    assert.equal(Number(plan.cambiados[0].stock.toFixed(4)), 1.8, 'las dos citas sobre el mismo inventario');
});

test('una cita que ya desconto no vuelve a descontar', () => {
    const plan = cargar('2026-12-07')({
        ...base,
        inventoryMovements: [{ id: 'inv_reserva_1_esmalte', materialId: 'esmalte', quantity: -0.1, sourceIncomeId: 'reserva_1' }],
        incomeEntries: [{ id: 'reserva_1', source: 'reserva', serviceId: 'mani', date: '2026-12-06' }]
    });
    assert.deepEqual(plan, { nuevos: [], cambiados: [] });
});

test('anotar el stock a mano no le resta las citas de antes', () => {
    const citas = [];
    for (let dia = 6; dia <= 31; dia += 1) {
        citas.push({ id: `reserva_${dia}`, source: 'reserva', serviceId: 'mani', date: `2026-12-${String(dia).padStart(2, '0')}` });
    }
    citas.push({ id: 'reserva_hoy', source: 'reserva', serviceId: 'mani', date: '2027-01-01' });
    const plan = cargar('2027-01-01')({
        ...base,
        // El 1 de enero cuenta sus frascos y anota 2.
        inventoryMovements: [{ id: 'inv_a', materialId: 'esmalte', date: '2027-01-01', movementType: 'entrada', quantity: 2 }],
        incomeEntries: citas
    });
    assert.deepEqual(plan.nuevos.map((m) => m.id), ['inv_reserva_hoy_esmalte'], 'solo la cita de ese dia en adelante');
    assert.equal(Number(plan.cambiados[0].stock.toFixed(4)), 1.9);
});

test('un producto anotado hace tiempo sigue descontando todas las citas', () => {
    const plan = cargar('2026-12-08')({
        ...base,
        inventoryMovements: [{ id: 'inv_a', materialId: 'esmalte', date: '2026-12-01', movementType: 'entrada', quantity: 2 }],
        incomeEntries: [
            { id: 'reserva_1', source: 'reserva', serviceId: 'mani', date: '2026-12-06' },
            { id: 'reserva_2', source: 'reserva', serviceId: 'mani', date: '2026-12-08' }
        ]
    });
    assert.equal(plan.nuevos.length, 2);
});
