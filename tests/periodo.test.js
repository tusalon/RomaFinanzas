const test = require('node:test');
const assert = require('node:assert/strict');

const {
    buildFinancePeriod,
    buildServiceStats,
    estimarServiciosDelMes,
    gastosFijosParaRepartir,
    gastosFijosPendientesDelMes,
    getMonthBounds,
    idsConTasaPorFechaDesfasada,
    buildCierreDeCaja,
    buildPagosEquipo,
    prefijoPagoEquipo,
    limitarPorcentajeComision,
    buildComparacionMes,
    buildGananciaPorHora,
    buildPorDiaSemana,
    buildPuntoEquilibrio
} = require('../utils/finance.js');

const config = { mainCurrency: 'CUP', desiredMargin: 60, rates: { USD: 400 } };
const DIC = getMonthBounds('2026-12-05');

// Ficha de manicura: 300 de materiales, 100 extra, 600 de pagos mensuales
// repartidos y 0 de tu hora. Costo completo 1000; directo 400.
const FICHA = {
    id: 'f1',
    serviceId: 's1',
    totals: { materialCostMain: 300, extraCostMain: 100, laborCostMain: 0, overheadCostMain: 600, totalCostMain: 1000 }
};

const cerca = (actual, esperado, mensaje) => assert.ok(Math.abs(actual - esperado) < 1e-6, `${mensaje || ''} ${actual} != ${esperado}`);

const cobro = (id, date, amount, extra = {}) => ({
    id, date, serviceId: 's1', amount, currency: 'CUP', rateToMain: 1, amountMain: amount, ...extra
});
const gasto = (id, date, type, category, amount, extra = {}) => ({
    id, date, type, category, description: extra.description || category, amount, currency: 'CUP', rateToMain: 1, amountMain: amount, ...extra
});

test('los pagos mensuales se restan una sola vez, no dentro de la ficha y otra vez enteros', () => {
    const state = {
        config,
        costSheets: [FICHA],
        incomeEntries: [cobro('c1', '2026-12-03', 3000, { costSheetId: 'f1', unitCostMain: 1000 })],
        expenseEntries: [gasto('g1', '2026-12-01', 'fijo', 'Renta', 31000)]
    };
    const mes = buildFinancePeriod(state, DIC);
    assert.equal(mes.serviceCostTotal, 400, 'solo materiales y extras de la ficha');
    cerca(mes.expenseTotal, 31000, 'la renta del mes, una vez');
    cerca(mes.profit, 3000 - 400 - 31000);
});

test('la renta se reparte por dia: hoy le toca un dia, no el mes entero', () => {
    const state = {
        config,
        costSheets: [],
        incomeEntries: [],
        expenseEntries: [gasto('g1', '2026-12-01', 'fijo', 'Renta', 31000)]
    };
    const hoy = buildFinancePeriod(state, { from: '2026-12-01', to: '2026-12-01' });
    assert.equal(hoy.expenseTotal, 1000, '31000 / 31 dias');
    const otroDia = buildFinancePeriod(state, { from: '2026-12-20', to: '2026-12-20' });
    assert.equal(otroDia.expenseTotal, 1000, 'tambien los dias en que no se anoto');
    const semana = buildFinancePeriod(state, { from: '2026-11-30', to: '2026-12-02' });
    cerca(semana.expenseTotal, 2000, 'solo los dias de diciembre: la renta de noviembre no se anoto');
    assert.equal(hoy.cashExpenseTotal, 31000, 'pero la caja si ve el pago entero el dia en que salio');
});

test('las compras de material cuentan en la parte de lo cobrado que no tiene ficha', () => {
    const state = {
        config,
        costSheets: [FICHA],
        incomeEntries: [
            cobro('c1', '2026-12-03', 3000, { costSheetId: 'f1', unitCostMain: 1000 }),
            cobro('c2', '2026-12-04', 1000)
        ],
        expenseEntries: [gasto('g1', '2026-12-02', 'cotidiano', 'Materiales de uso rápido', 800)]
    };
    const mes = buildFinancePeriod(state, DIC);
    assert.equal(mes.noSheetShare, 0.25, '1000 de 4000 no tiene ficha');
    assert.equal(mes.materialPurchaseTotal, 200);
    assert.equal(mes.profit, 4000 - 400 - 200);

    const sinFichas = buildFinancePeriod({ ...state, incomeEntries: [cobro('c2', '2026-12-04', 1000)] }, DIC);
    assert.equal(sinFichas.materialPurchaseTotal, 800, 'sin ninguna ficha, la compra cuenta entera');

    const conTodas = buildFinancePeriod({ ...state, incomeEntries: [state.incomeEntries[0]] }, DIC);
    assert.equal(conTodas.materialPurchaseTotal, 0, 'con ficha en todo, la ficha ya lo cubre');
});

test('la propina va aparte: no es ganancia del salon ni cuenta en el margen', () => {
    const state = {
        config,
        costSheets: [],
        incomeEntries: [cobro('c1', '2026-12-03', 2000, { tipAmount: 500, tipCurrency: 'CUP', tipRateToMain: 1, tipAmountMain: 500 })],
        expenseEntries: []
    };
    const mes = buildFinancePeriod(state, DIC);
    assert.equal(mes.incomeTotal, 2000);
    assert.equal(mes.tipTotal, 500);
    assert.equal(mes.profit, 2000);
    assert.equal(mes.cashFlow, 2000);
});

test('cita completada sin cobro anotado: cuenta su precio de lista y se marca como estimada', () => {
    const state = {
        config,
        costSheets: [],
        incomeEntries: [
            cobro('c1', '2026-12-03', 2000, { paymentMethod: 'Reserva completada' }),
            cobro('c2', '2026-12-03', 1500, { paymentMethod: 'Cobro real' })
        ],
        expenseEntries: []
    };
    const mes = buildFinancePeriod(state, DIC);
    assert.equal(mes.incomeTotal, 3500);
    assert.equal(mes.estimatedIncomeTotal, 2000);
    assert.equal(mes.estimatedCount, 1);
});

test('equipo: su parte del mes repartida por dia, y nada despues de su vida util', () => {
    const lampara = gasto('g1', '2026-10-15', 'herramienta', 'Lámparas', 12000, { usefulLifeMonths: 3 });
    const state = { config, costSheets: [], incomeEntries: [], expenseEntries: [lampara] };
    cerca(buildFinancePeriod(state, { from: '2026-11-01', to: '2026-11-30' }).expenseTotal, 4000);
    cerca(buildFinancePeriod(state, { from: '2026-11-10', to: '2026-11-10' }).expenseTotal, 4000 / 30);
    cerca(buildFinancePeriod(state, DIC).expenseTotal, 4000, 'tercer mes');
    assert.equal(buildFinancePeriod(state, { from: '2027-01-01', to: '2027-01-31' }).expenseTotal, 0, 'ya se pago entera');
    assert.equal(buildFinancePeriod(state, { from: '2026-10-01', to: '2026-10-14' }).expenseTotal, 0, 'antes de comprarla');
});

test('cobro con ficha vieja sin desglose: se usa el costo guardado', () => {
    const state = {
        config,
        costSheets: [{ id: 'vieja', totals: { totalCostMain: 900 } }],
        incomeEntries: [cobro('c1', '2026-12-03', 3000, { costSheetId: 'vieja', unitCostMain: 900 })],
        expenseEntries: []
    };
    assert.equal(buildFinancePeriod(state, DIC).serviceCostTotal, 900);
});

test('lo que deja cada servicio usa el costo directo', () => {
    const state = {
        config,
        services: [{ id: 's1', name: 'Manicura' }],
        costSheets: [FICHA],
        incomeEntries: [cobro('c1', '2026-12-03', 3000, { costSheetId: 'f1', unitCostMain: 1000 })],
        expenseEntries: []
    };
    const [fila] = buildServiceStats(buildFinancePeriod(state, DIC), state);
    assert.deepEqual(fila, { name: 'Manicura', count: 1, amount: 3000, cost: 400, contribution: 2600 });
});

test('servicios del mes para la ficha: el mes pasado o lo que va de mes llevado a mes entero', () => {
    const cobros = (mes, n) => Array.from({ length: n }, (_, i) => ({ date: `${mes}-${String((i % 28) + 1).padStart(2, '0')}` }));
    assert.equal(estimarServiciosDelMes(cobros('2026-11', 80), '2026-12-05'), 80);
    assert.equal(estimarServiciosDelMes(cobros('2026-12', 20), '2026-12-05'), 124, '20 en 5 dias -> 124 en 31');
    assert.equal(estimarServiciosDelMes([], '2026-12-01'), 30, 'sin datos, 30');
});

test('la ficha reparte los pagos del mes pasado que aun no se anotaron este mes', () => {
    const entries = [
        gasto('nov-renta', '2026-11-01', 'fijo', 'Renta', 20000),
        gasto('nov-luz', '2026-11-03', 'fijo', 'Corriente', 3000),
        gasto('dic-luz', '2026-12-02', 'fijo', 'Corriente', 3500)
    ];
    const filas = gastosFijosParaRepartir(entries, config, '2026-12-05');
    assert.deepEqual(filas.map((f) => [f.id, f.amount]), [['dic-luz', 3500], ['nov-renta', 20000]]);
});

test('pagos mensuales pendientes: los del mes pasado que faltan este mes', () => {
    const entries = [
        gasto('a', '2026-11-01', 'fijo', 'Renta', 20000),
        gasto('b', '2026-11-03', 'fijo', 'Corriente', 3000),
        gasto('c', '2026-12-02', 'fijo', 'Corriente', 3500),
        gasto('d', '2026-11-04', 'cotidiano', 'Transporte', 500)
    ];
    const pendientes = gastosFijosPendientesDelMes(entries, '2026-12-05');
    assert.deepEqual(pendientes.map((p) => [p.category, p.amount]), [['Renta', 20000]]);
    assert.deepEqual(
        gastosFijosPendientesDelMes(entries, '2027-01-05').map((p) => [p.category, p.amount]),
        [['Corriente', 3500]],
        'en enero el mes pasado es diciembre, con su importe de diciembre'
    );
});

test('tasa por fecha: encuentra lo que el servidor guardo con otra tasa', () => {
    const conTramo = {
        config: { ...config, rates: { ...config.rates, MLC: 200, EUR: 420, historial: [{ moneda: 'USD', desde: '2026-11-01', hasta: '2026-11-30', tasa: 350 }] } },
        incomeEntries: [
            { id: 'nov', date: '2026-11-10', amount: 10, currency: 'USD', rateToMain: 400, amountMain: 4000 },
            { id: 'nov-bien', date: '2026-11-11', amount: 10, currency: 'USD', rateToMain: 350, amountMain: 3500 },
            { id: 'dic', date: '2026-12-02', amount: 10, currency: 'USD', rateToMain: 400, amountMain: 4000 },
            { id: 'cup', date: '2026-11-10', amount: 3000, currency: 'CUP', rateToMain: 1, amountMain: 3000 }
        ],
        expenseEntries: [
            { id: 'g', date: '2026-11-15', amount: 20, currency: 'USD', rateToMain: 400, amountMain: 8000 }
        ]
    };
    assert.deepEqual(idsConTasaPorFechaDesfasada(conTramo), { cobros: ['nov'], gastos: ['g'] });
    assert.deepEqual(
        idsConTasaPorFechaDesfasada({ ...conTramo, config }),
        { cobros: [], gastos: [] },
        'sin tasas por fecha no hay nada que hacer'
    );
});

test('cierre de caja: efectivo menos lo pagado, por moneda; transferencias y propinas aparte', () => {
    const state = {
        config,
        incomeEntries: [
            { id: 'a', date: '2026-12-05', amount: 3000, currency: 'CUP', paymentMethod: 'Cobro real' },
            { id: 'b', date: '2026-12-05', amount: 2000, currency: 'CUP', paymentMethod: 'Reserva completada' },
            { id: 'c', date: '2026-12-05', amount: 1500, currency: 'CUP', paymentMethod: 'Transferencia', tipAmount: 200, tipCurrency: 'CUP' },
            { id: 'd', date: '2026-12-05', amount: 20, currency: 'USD', paymentMethod: 'Efectivo', tipAmount: 2, tipCurrency: 'USD' },
            { id: 'ayer', date: '2026-12-04', amount: 9999, currency: 'CUP', paymentMethod: 'Efectivo' }
        ],
        expenseEntries: [
            { id: 'g1', date: '2026-12-05', amount: 800, currency: 'CUP' },
            { id: 'g2', date: '2026-12-05', amount: 5, currency: 'USD' }
        ]
    };
    const cierre = buildCierreDeCaja(state, '2026-12-05');
    assert.deepEqual(cierre.monedas, [
        { moneda: 'CUP', efectivo: 5000, transferencia: 1500, estimado: 2000, propinas: 200, salidas: 800, enCaja: 4200 },
        { moneda: 'USD', efectivo: 20, transferencia: 0, estimado: 0, propinas: 2, salidas: 5, enCaja: 15 }
    ]);
    assert.equal(cierre.cobros, 4);
    assert.equal(cierre.estimados, 1);
});

test('pagos al equipo: comision sin propinas, renta fija, y una cita de varios servicios cuenta una vez', () => {
    const state = {
        config,
        incomeEntries: [
            cobro('reserva_10', '2026-12-05', 3000, { bookingId: '10', tipAmount: 300, tipCurrency: 'CUP', tipRateToMain: 1, tipAmountMain: 300 }),
            cobro('reserva_10__2', '2026-12-05', 1000, { bookingId: '10' }),
            cobro('reserva_11', '2026-12-06', 2000, { bookingId: '11' }),
            cobro('reserva_12', '2026-11-30', 9000, { bookingId: '12' }),
            cobro('manual', '2026-12-05', 500)
        ]
    };
    const equipo = {
        profesionales: [
            { id: 1, nombre: 'Yuli', activo: true },
            { id: 2, nombre: 'Ana', activo: true },
            { id: 3, nombre: 'Se fue', activo: false }
        ],
        citas: [{ id: 10, profesional_id: '1' }, { id: 11, profesional_id: '2' }, { id: 12, profesional_id: '1' }]
    };
    const ajustes = { 1: { modo: 'comision', porcentaje: 40 }, 2: { modo: 'renta', renta: 5000, periodo: 'mes' } };
    const filas = buildPagosEquipo(state, equipo, ajustes, { from: '2026-12-01', to: '2026-12-07' });
    assert.deepEqual(filas.map((f) => [f.nombre, f.citas, f.cobrado, f.propinas, f.leToca, f.renta, f.periodoRenta]), [
        ['Yuli', 1, 4000, 300, 1600, 0, 'semana'],
        ['Ana', 1, 2000, 0, 0, 5000, 'mes']
    ], 'la que ya no trabaja y no atendio nada no sale');
});

test('comparar: este mes contra los mismos dias del mes anterior', () => {
    const state = {
        config,
        costSheets: [],
        incomeEntries: [
            cobro('d1', '2026-12-02', 3000),
            cobro('d2', '2026-12-05', 3000),
            cobro('n1', '2026-11-03', 2000),
            cobro('n2', '2026-11-20', 9000)
        ],
        expenseEntries: []
    };
    const c = buildComparacionMes(state, '2026-12', '2026-12-05');
    assert.equal(c.dias, 5);
    assert.equal(c.previo.incomeTotal, 2000, 'del 1 al 5 de noviembre, no el mes entero');
    assert.equal(c.cambioIngresos, 200);
    assert.equal(c.cambioCobros, 1);
    const cerrado = buildComparacionMes(state, '2026-11', '2026-12-05');
    assert.equal(cerrado.actual.incomeTotal, 11000, 'un mes cerrado va entero');
});

test('ganancia por hora, por dia de la semana y punto de equilibrio', () => {
    const state = {
        config,
        services: [{ id: 's1', name: 'Manicura', duration: 60 }, { id: 's2', name: 'Cejas', duration: 15 }],
        costSheets: [FICHA],
        incomeEntries: [
            cobro('c1', '2026-12-01', 3000, { costSheetId: 'f1', unitCostMain: 1000 }),
            { ...cobro('c2', '2026-12-05', 1000), serviceId: 's2' }
        ],
        expenseEntries: [gasto('r', '2026-12-01', 'fijo', 'Renta', 31000)]
    };
    const mes = buildFinancePeriod(state, DIC);
    assert.deepEqual(buildGananciaPorHora(mes, state).map((r) => [r.name, Math.round(r.porHora)]), [['Cejas', 4000], ['Manicura', 2600]]);
    const dias = buildPorDiaSemana(mes, state);
    assert.deepEqual([dias[1].dia, dias[1].cobros, dias[5].dia, dias[5].ingresos], ['Martes', 1, 'Sábado', 1000]);
    const pe = buildPuntoEquilibrio(state, '2026-12-05');
    assert.equal(pe.deja, 1800, '(3000 + 1000 - 400) / 2 cobros');
    assert.equal(pe.necesarios, 18, '31000 / 1800, hacia arriba');
    assert.equal(pe.faltan, 16);
});

test('servicios que faltan: el dia 1 cuenta la renta del mes pasado aunque no este anotada', () => {
    const state = {
        config,
        services: [],
        costSheets: [],
        incomeEntries: [
            cobro('e1', '2027-01-01', 2500),
            ...Array.from({ length: 40 }, (_, i) => cobro(`d${i}`, '2026-12-10', 2500))
        ],
        expenseEntries: [
            gasto('renta', '2026-12-03', 'fijo', 'Renta', 10000),
            gasto('lampara', '2026-10-01', 'herramienta', 'Equipo', 12000, { usefulLifeMonths: 24 })
        ]
    };
    const pe = buildPuntoEquilibrio(state, '2027-01-01');
    assert.equal(pe.fijos, 10500, 'renta de diciembre + 500 de la lampara');
    assert.equal(pe.necesarios, 5);
    assert.equal(pe.faltan, 4, 'con 1 servicio no esta cubierto');
    // Ya anotada en enero, no se cuenta dos veces.
    state.expenseEntries.push(gasto('renta2', '2027-01-01', 'fijo', 'Renta', 10000));
    assert.equal(buildPuntoEquilibrio(state, '2027-01-01').fijos, 10500);
});

test('pagos al equipo: lo ya anotado en el periodo se descuenta y no se paga dos veces', () => {
    const equipo = {
        profesionales: [{ id: 1, nombre: 'Ana' }, { id: 2, nombre: 'Ana María' }],
        citas: [{ id: 10, profesional_id: '1' }, { id: 11, profesional_id: '2' }, { id: 12, profesional_id: '1' }]
    };
    const ajustes = { 1: { modo: 'comision', porcentaje: 40 }, 2: { modo: 'comision', porcentaje: 50 } };
    const pago = (id, date, nombre, amount, etiqueta) => gasto(id, date, 'cotidiano', 'Comisión', amount, { description: `${prefijoPagoEquipo(nombre)}${etiqueta})` });
    const state = {
        config,
        incomeEntries: [
            cobro('c10', '2026-12-08', 4000, { bookingId: '10' }),
            cobro('c11', '2026-12-08', 2000, { bookingId: '11' }),
            cobro('c12', '2026-12-02', 1000, { bookingId: '12' })
        ],
        expenseEntries: []
    };
    const semana = { from: '2026-12-07', to: '2026-12-09' };
    const mes = { from: '2026-12-01', to: '2026-12-31' };
    const ana = (rango) => buildPagosEquipo(state, equipo, ajustes, rango)[0];

    assert.deepEqual([ana(semana).leToca, ana(semana).pagado, ana(semana).falta], [1600, 0, 1600]);

    // Paga la semana: un segundo toque ya no tiene nada que anotar.
    state.expenseEntries.push(pago('p1', '2026-12-09', 'Ana', 1600, 'esta semana'));
    assert.deepEqual([ana(semana).pagado, ana(semana).falta], [1600, 0]);
    // Al mirar el mes, lo pagado de la semana cuenta: solo falta la cita del dia 2.
    assert.deepEqual([ana(mes).leToca, ana(mes).pagado, ana(mes).falta], [2000, 1600, 400]);
    // El pago de Ana no se le apunta a Ana María.
    const anaMaria = buildPagosEquipo(state, equipo, ajustes, mes)[1];
    assert.deepEqual([anaMaria.leToca, anaMaria.pagado, anaMaria.falta], [1000, 0, 1000]);
    // Un pago de otro mes no cuenta, y pagar de mas no deja un numero negativo.
    state.expenseEntries.push(pago('p0', '2026-11-30', 'Ana', 900, 'noviembre'), pago('p2', '2026-12-09', 'Ana', 700, 'diciembre'));
    assert.deepEqual([ana(mes).pagado, ana(mes).falta], [2300, 0]);
});

test('pagos al equipo: la comision no pasa de 100 % ni baja de 0', () => {
    assert.deepEqual(['40', 150, -20, '', 'abc', '100'].map(limitarPorcentajeComision), [40, 100, 0, 0, 0, 100]);
    const state = { config, incomeEntries: [cobro('c10', '2026-12-08', 4000, { bookingId: '10' })], expenseEntries: [] };
    const equipo = { profesionales: [{ id: 1, nombre: 'Ana' }], citas: [{ id: 10, profesional_id: '1' }] };
    const fila = (porcentaje) => buildPagosEquipo(state, equipo, { 1: { modo: 'comision', porcentaje } }, { from: '2026-12-01', to: '2026-12-31' })[0];
    // Un ajuste viejo guardado con 400 % no paga mas de lo cobrado.
    assert.deepEqual([fila(400).porcentaje, fila(400).leToca], [100, 4000]);
    assert.deepEqual([fila(-5).porcentaje, fila(-5).leToca], [0, 0]);
});
