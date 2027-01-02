// Las monedas que se pueden elegir: peso cubano, dolar y euro.
const SUPPORTED_CURRENCIES = ['CUP', 'USD', 'EUR'];

// El MLC se quito el 01-01-2027. Lo que ya estaba anotado en MLC no se toca:
// se sigue leyendo y convirtiendo con la tasa que tenia guardada, pero no se
// ofrece para nada nuevo.
const MONEDAS_ANTERIORES = ['MLC'];
const MONEDAS_CONOCIDAS = [...SUPPORTED_CURRENCIES, ...MONEDAS_ANTERIORES];

// Para un selector de moneda: las de siempre y, si lo que se esta editando
// esta en una moneda anterior, tambien esa, para que no cambie sola al abrirlo.
function monedasParaElegir(actual = '') {
    return MONEDAS_ANTERIORES.includes(actual) ? [...SUPPORTED_CURRENCIES, actual] : SUPPORTED_CURRENCIES;
}

const EXPENSE_TYPES = [
    {
        id: 'fijo',
        label: 'Fijo mensual',
        description: 'Renta, corriente, salario, internet o pagos que se repiten.'
    },
    {
        id: 'cotidiano',
        label: 'Cotidiano',
        description: 'Café, galletas, transporte, comida u otros gastos del día.'
    },
    {
        id: 'herramienta',
        label: 'Herramienta/equipo',
        description: 'Lámparas, alicates, muebles o equipos que duran varios meses.'
    }
];

const EXPENSE_CATEGORIES = {
    fijo: ['Renta', 'Corriente', 'Salario', 'Internet', 'Teléfono', 'Impuestos ONAT', 'Contabilidad', 'RservasRoma', 'Otro fijo'],
    cotidiano: ['Materiales de uso rápido', 'Combustible de la planta', 'Café y galletas', 'Transporte', 'Comida', 'Publicidad', 'Comisión', 'Otro cotidiano'],
    herramienta: ['Lámparas', 'Alicates', 'Limas', 'Muebles', 'Equipos', 'Herramientas', 'Otro equipo']
};

function getTodayKey() {
    return getLocalDateKey(new Date());
}

function getLocalDateKey(date = new Date(), timeZone = 'America/Havana') {
    const parts = new Intl.DateTimeFormat('en-US', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).formatToParts(date);
    const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    return `${values.year}-${values.month}-${values.day}`;
}

function makeId(prefix) {
    return `${prefix}_${Date.now()}_${Math.random().toString(16).slice(2)}`;
}

function normalizeFinanceText(value) {
    return String(value || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
}

function toNumber(value) {
    if (typeof value === 'number') {
        return Number.isFinite(value) ? value : 0;
    }

    const rawValue = String(value ?? '')
        .trim()
        .replace(/\s+/g, '');

    if (!rawValue) return 0;

    const lastComma = rawValue.lastIndexOf(',');
    const lastDot = rawValue.lastIndexOf('.');
    const separators = (rawValue.match(/[.,]/g) || []).length;
    let cleanValue = rawValue;

    if (separators === 1) {
        const separatorIndex = Math.max(lastComma, lastDot);
        const before = rawValue.slice(0, separatorIndex);
        const after = rawValue.slice(separatorIndex + 1);
        const isLikelyThousands = before.length > 0 && after.length === 3 && before !== '0';
        cleanValue = isLikelyThousands ? `${before}${after}` : `${before}.${after}`;
    } else if (separators > 1) {
        const decimalIndex = Math.max(lastComma, lastDot);
        cleanValue = `${rawValue.slice(0, decimalIndex).replace(/[.,]/g, '')}.${rawValue.slice(decimalIndex + 1).replace(/[.,]/g, '')}`;
    }

    const numberValue = Number(cleanValue);
    return Number.isFinite(numberValue) ? numberValue : 0;
}

// TASAS POR FECHAS
// En Cuba el dolar se mueve de una semana a otra, y una sola tasa "de hoy" no
// sirve para el mes: un cobro de 20 USD del dia 5 no vale lo mismo en CUP que
// uno del dia 14. config.rates.historial guarda tramos:
//     { moneda: 'USD', desde: '2026-09-03', hasta: '2026-09-12', tasa: 690 }
// Para una fecha manda el tramo que la contiene; si dos se pisan (el dia 12 en
// "3 al 12" y "12 al 15") manda el que empieza mas tarde, que es el mas nuevo.
// Fuera de todo tramo, la tasa de siempre (config.rates.USD).
//
// Va DENTRO de rates y no en una columna nueva a proposito: el servidor guarda
// rates entero tal como llega, asi que no hace falta tocar la base ni el RPC.
function getTasasPorFecha(config) {
    const historial = config?.rates?.historial;
    return Array.isArray(historial) ? historial : [];
}

function getTasaEnFecha(currency, config, fecha = null) {
    if (currency === 'CUP') return 1;
    if (fecha) {
        const dia = String(fecha).slice(0, 10);
        const tramo = getTasasPorFecha(config)
            .filter((t) => t.moneda === currency && t.desde <= dia && dia <= t.hasta && toNumber(t.tasa) > 0)
            .sort((a, b) => String(b.desde).localeCompare(String(a.desde)))[0];
        if (tramo) return toNumber(tramo.tasa);
    }
    return toNumber((config.rates || {})[currency]);
}

// fecha es opcional: sin ella se usa la tasa de siempre, como antes.
function getRateToMainCurrency(currency, config, fecha = null) {
    const mainCurrency = config.mainCurrency || 'CUP';
    const sourceCurrency = currency || mainCurrency;

    if (!MONEDAS_CONOCIDAS.includes(sourceCurrency) || !MONEDAS_CONOCIDAS.includes(mainCurrency)) {
        return null;
    }

    if (sourceCurrency === mainCurrency) return 1;

    const sourceRateInCup = getTasaEnFecha(sourceCurrency, config, fecha);
    const mainRateInCup = getTasaEnFecha(mainCurrency, config, fecha);

    if (sourceRateInCup <= 0 || mainRateInCup <= 0) return null;
    return sourceRateInCup / mainRateInCup;
}

function convertToMainCurrency(amount, currency, config, fecha = null) {
    const value = toNumber(amount);
    const mainCurrency = config.mainCurrency || 'CUP';
    const sourceCurrency = currency || mainCurrency;
    const rateToMain = getRateToMainCurrency(sourceCurrency, config, fecha);

    if (rateToMain === null) {
        throw new Error(`Falta una tasa valida para convertir ${sourceCurrency} a ${mainCurrency}.`);
    }

    return value * rateToMain;
}

function createMoneySnapshot(amount, currency, config, fecha = null) {
    const cleanAmount = toNumber(amount);
    const cleanCurrency = currency || config.mainCurrency || 'CUP';
    const rateToMain = getRateToMainCurrency(cleanCurrency, config, fecha);

    if (rateToMain === null) {
        throw new Error(`Configura la tasa de ${cleanCurrency} antes de guardar.`);
    }

    return {
        amount: cleanAmount,
        currency: cleanCurrency,
        rateToMain,
        amountMain: cleanAmount * rateToMain
    };
}

function getHistoricalAmountMain(entry, config) {
    const savedAmountMain = Number(entry?.amountMain);
    const savedRate = Number(entry?.rateToMain);
    if (Number.isFinite(savedAmountMain) && Number.isFinite(savedRate) && savedRate > 0) {
        return savedAmountMain;
    }

    return convertToMainCurrency(entry?.amount, entry?.currency, config, entry?.date);
}

function getHistoricalTipMain(entry, config) {
    const tipAmount = toNumber(entry?.tipAmount);
    if (tipAmount <= 0) return 0;

    const savedTipMain = Number(entry?.tipAmountMain);
    const savedTipRate = Number(entry?.tipRateToMain);
    if (Number.isFinite(savedTipMain) && Number.isFinite(savedTipRate) && savedTipRate > 0) {
        return savedTipMain;
    }

    return convertToMainCurrency(tipAmount, entry?.tipCurrency || entry?.currency, config, entry?.date);
}

function getIncomeCollectedMain(entry, config) {
    return getHistoricalAmountMain(entry, config) + getHistoricalTipMain(entry, config);
}

function validarTasasPorFecha(historial = []) {
    const errores = [];
    const esFecha = (valor) => /^\d{4}-\d{2}-\d{2}$/.test(String(valor || ''));
    historial.forEach((tramo, indice) => {
        const n = indice + 1;
        // Un tramo viejo en MLC se deja pasar: si no, no se podria guardar nada mas.
        if (!MONEDAS_CONOCIDAS.includes(tramo.moneda) || tramo.moneda === 'CUP') {
            errores.push(`Tasa por fechas ${n}: elige USD o EUR.`);
        } else if (!esFecha(tramo.desde) || !esFecha(tramo.hasta)) {
            errores.push(`Tasa por fechas ${n}: pon las dos fechas.`);
        } else if (tramo.desde > tramo.hasta) {
            errores.push(`Tasa por fechas ${n}: la fecha "desde" va antes que "hasta".`);
        } else if (toNumber(tramo.tasa) <= 0) {
            errores.push(`Tasa por fechas ${n}: la tasa tiene que ser mayor que cero.`);
        }
    });
    return errores;
}

// Un cobro o gasto guardado congela su tasa. Cuando la duena pone una tasa
// para unas fechas, los que ya estaban guardados en esas fechas hay que
// rehacerlos. Solo se tocan los importes que dependen de la tasa: el costo
// del servicio (unitCostMain) se queda como estaba.
function recalcularDineroDeCobro(entry, config) {
    const fecha = entry.date;
    const rateToMain = getRateToMainCurrency(entry.currency || config.mainCurrency, config, fecha);
    const tipRateToMain = getRateToMainCurrency(entry.tipCurrency || entry.currency || config.mainCurrency, config, fecha);
    if (rateToMain === null || tipRateToMain === null) return entry;
    const amountMain = toNumber(entry.amount) * rateToMain;
    const unitCostMain = toNumber(entry.unitCostMain);
    const profitMain = amountMain - unitCostMain;
    return {
        ...entry,
        rateToMain,
        amountMain,
        tipRateToMain,
        tipAmountMain: Math.max(toNumber(entry.tipAmount), 0) * tipRateToMain,
        profitMain,
        margin: amountMain > 0 ? (profitMain / amountMain) * 100 : 0
    };
}

function recalcularDineroDeGasto(entry, config) {
    const rateToMain = getRateToMainCurrency(entry.currency || config.mainCurrency, config, entry.date);
    if (rateToMain === null) return entry;
    return { ...entry, rateToMain, amountMain: toNumber(entry.amount) * rateToMain };
}

// Que cobros y gastos cambian si se aplican estos tramos. Solo los que caen
// dentro de un tramo, en una moneda que no es la principal, y cuyo importe
// cambia de verdad (no se reescribe lo que ya esta bien).
// tramosAnteriores: los que habia antes de guardar. Sus fechas tambien se
// revisan: si la duena quita un tramo equivocado, esos cobros tienen que
// volver a la tasa de hoy, no quedarse con la mala para siempre.
function planificarTasasPorFecha(state, config, tramosAnteriores = []) {
    const tramos = [...getTasasPorFecha(config), ...(tramosAnteriores || [])];
    const mainCurrency = config.mainCurrency || 'CUP';
    const enAlgunTramo = (fecha) => tramos.some((t) => t.desde <= String(fecha || '').slice(0, 10) && String(fecha || '').slice(0, 10) <= t.hasta);
    const distinto = (a, b) => Math.abs(toNumber(a) - toNumber(b)) > 0.005;

    const cobros = (state.incomeEntries || [])
        .filter((e) => enAlgunTramo(e.date))
        .filter((e) => (e.currency || mainCurrency) !== mainCurrency
            || (toNumber(e.tipAmount) > 0 && (e.tipCurrency || e.currency || mainCurrency) !== mainCurrency))
        .map((e) => ({ antes: e, despues: recalcularDineroDeCobro(e, config) }))
        .filter(({ antes, despues }) => distinto(antes.amountMain, despues.amountMain) || distinto(antes.tipAmountMain, despues.tipAmountMain))
        .map(({ despues }) => despues);

    const gastos = (state.expenseEntries || [])
        .filter((e) => enAlgunTramo(e.date) && (e.currency || mainCurrency) !== mainCurrency)
        .map((e) => ({ antes: e, despues: recalcularDineroDeGasto(e, config) }))
        .filter(({ antes, despues }) => distinto(antes.amountMain, despues.amountMain))
        .map(({ despues }) => despues);

    return { cobros, gastos };
}

// Cobros y gastos que el servidor tiene con otra tasa que la de su fecha. El
// servidor guarda cada cobro con la tasa del dia en que se guardo y no la
// cambia despues (comprobado en produccion el 05-12-2026); la funcion
// fijar_tasas_por_fecha_roma_finanzas (supabase/fase0-servidor-2-tasas.sql) los
// pone al dia con la misma regla que getTasaEnFecha. Solo hay algo que hacer
// en los salones con tasas por fecha (12 de 95 el 05-12-2026).
function idsConTasaPorFechaDesfasada(state) {
    const config = state?.config || {};
    if (!getTasasPorFecha(config).length) return { cobros: [], gastos: [] };
    const { cobros, gastos } = planificarTasasPorFecha(state, config, []);
    return {
        cobros: cobros.map((entry) => String(entry.id)),
        gastos: gastos.map((entry) => String(entry.id))
    };
}

function validateFinanceConfig(config) {
    const errors = [];
    const mainCurrency = config.mainCurrency || 'CUP';
    if (!MONEDAS_CONOCIDAS.includes(mainCurrency)) {
        errors.push('Selecciona una moneda principal valida.');
    }

    SUPPORTED_CURRENCIES
        .filter((currency) => currency !== 'CUP')
        .forEach((currency) => {
            if (toNumber(config.rates?.[currency]) <= 0) {
                errors.push(`La tasa de ${currency} debe ser mayor que cero.`);
            }
        });

    const desiredMargin = toNumber(config.desiredMargin);
    if (desiredMargin <= 0 || desiredMargin >= 100) {
        errors.push('El margen deseado debe estar entre 1% y 99%.');
    }

    errors.push(...validarTasasPorFecha(getTasasPorFecha(config)));

    return errors;
}

function formatMoney(amount, currency) {
    const value = toNumber(amount);
    return `${value.toLocaleString('en-US', {
        minimumFractionDigits: value % 1 === 0 ? 0 : 2,
        maximumFractionDigits: 2
    })} ${currency}`;
}

function getExpenseTypeMeta(type) {
    return EXPENSE_TYPES.find((item) => item.id === normalizeExpenseType(type)) || EXPENSE_TYPES[1];
}

function normalizeExpenseType(type) {
    if (type === 'diario') return 'cotidiano';
    return EXPENSE_TYPES.some((item) => item.id === type) ? type : 'cotidiano';
}

function getExpenseCategories(type) {
    return EXPENSE_CATEGORIES[normalizeExpenseType(type)] || EXPENSE_CATEGORIES.cotidiano;
}

function getMonthsBetween(startDate, endDate) {
    if (!(startDate instanceof Date) || !(endDate instanceof Date)) return 0;
    if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) return 0;
    return (endDate.getFullYear() - startDate.getFullYear()) * 12 + (endDate.getMonth() - startDate.getMonth());
}

function getExpenseMonthlyDepreciation(entry, config) {
    const amountMain = getHistoricalAmountMain(entry, config);
    const lifeMonths = Math.max(toNumber(entry.usefulLifeMonths), 1);
    return amountMain / lifeMonths;
}

function getExpenseImpact(entry, config, periodType = 'day', referenceDate = new Date()) {
    if (normalizeExpenseType(entry.type) !== 'herramienta') {
        return getHistoricalAmountMain(entry, config);
    }

    const purchaseDate = new Date(`${entry.date || getTodayKey()}T00:00:00`);
    if (purchaseDate > referenceDate) return 0;

    const lifeMonths = Math.max(toNumber(entry.usefulLifeMonths), 1);
    const elapsedMonths = getMonthsBetween(purchaseDate, referenceDate);
    if (elapsedMonths >= lifeMonths) return 0;

    const monthlyDepreciation = getExpenseMonthlyDepreciation(entry, config);
    if (periodType === 'month') return monthlyDepreciation;
    if (periodType === 'week') return monthlyDepreciation / 4.345;
    return monthlyDepreciation / 30;
}

function getMaterialCostPerUse(material) {
    if (!material) return 0;
    if (toNumber(material.costPerUse) > 0) return toNumber(material.costPerUse);
    const uses = Math.max(toNumber(material.uses), 1);
    return toNumber(material.cost) / uses;
}

function getMaterialCostPerUseMain(material, config) {
    if (!material) return 0;
    const uses = Math.max(toNumber(material.uses), 1);
    const purchaseCostMain = Number(material.purchaseCostMain);
    const purchaseRate = Number(material.purchaseRateToMain);

    if (Number.isFinite(purchaseCostMain) && Number.isFinite(purchaseRate) && purchaseRate > 0) {
        return purchaseCostMain / uses;
    }

    return convertToMainCurrency(getMaterialCostPerUse(material), material.currency, config);
}

function calculateCostSheet(service, materialUsages, extraExpenses, materials, config, options = {}) {
    if (!service) {
        return {
            priceMain: 0,
            materialCostMain: 0,
            extraCostMain: 0,
            laborCostMain: 0,
            overheadCostMain: 0,
            totalCostMain: 0,
            profitMain: 0,
            margin: 0,
            recommendedPriceMain: 0,
            materialRows: [],
            extraRows: []
        };
    }

    const materialRows = materialUsages.map((usage) => {
        const material = materials.find((item) => String(item.id) === String(usage.materialId));
        const quantity = toNumber(usage.quantity);
        const unitCost = getMaterialCostPerUse(material);
        const cost = unitCost * quantity;
        const costMain = getMaterialCostPerUseMain(material, config) * quantity;

        return { material, quantity, cost, costMain };
    }).filter((row) => row.material && row.quantity > 0);

    const extraRows = extraExpenses.map((expense) => {
        const amount = toNumber(expense.amount);
        return {
            ...expense,
            amount,
            costMain: convertToMainCurrency(amount, expense.currency || config.mainCurrency, config)
        };
    }).filter((row) => row.amount > 0);

    const priceMain = convertToMainCurrency(service.price, service.currency, config);
    const materialCostMain = materialRows.reduce((sum, row) => sum + row.costMain, 0);
    const extraCostMain = extraRows.reduce((sum, row) => sum + row.costMain, 0);
    const durationMinutes = Math.max(toNumber(options.durationMinutes), 0);
    const hourlyValueMain = convertToMainCurrency(toNumber(options.hourlyValue), options.hourlyCurrency || config.mainCurrency, config);
    const laborCostMain = hourlyValueMain > 0 && durationMinutes > 0 ? (hourlyValueMain / 60) * durationMinutes : 0;
    const overheadCostMain = toNumber(options.overheadCostMain);
    const totalCostMain = materialCostMain + extraCostMain + laborCostMain + overheadCostMain;
    const profitMain = priceMain - totalCostMain;
    const margin = priceMain > 0 ? (profitMain / priceMain) * 100 : 0;
    const targetMargin = Math.min(Math.max(toNumber(config.desiredMargin), 1), 95);
    const recommendedPriceMain = totalCostMain > 0 ? totalCostMain / (1 - targetMargin / 100) : priceMain;

    return {
        priceMain,
        materialCostMain,
        extraCostMain,
        laborCostMain,
        overheadCostMain,
        totalCostMain,
        profitMain,
        margin,
        recommendedPriceMain,
        materialRows,
        extraRows
    };
}

// ---------------------------------------------------------------------------
// RESUMEN DE UN PERIODO (panel: hoy, semana, mes; reporte: un mes)
//
// Una sola formula para todas las pantallas. Antes el panel y el reporte
// tenian cada uno la suya, y las dos contaban mal (revision del 04-12-2026):
// - Los pagos mensuales se restaban DOS veces: dentro del costo de la ficha
//   (que viene con "repartir pagos mensuales" marcado) y otra vez enteros.
// - Las compras de material no se restaban nunca, suponiendo que la ficha ya
//   las cubria. Medido el 05-12-2026: el 56 % de los cobros no tiene ficha.
// - La renta del mes caia entera el dia en que se anotaba.
// - La propina contaba como ganancia del salon.
//
// Reglas de ahora:
// - Entro: el precio de los servicios. La propina va aparte: es de quien
//   atendio.
// - Costo de los servicios: solo materiales y extras de la ficha. La parte de
//   pagos mensuales y el valor de tu hora sirven para calcular el PRECIO en la
//   ficha, pero aqui no se restan: los pagos mensuales ya se restan una vez.
// - Pago mensual: se reparte entre los dias de su mes.
// - Equipo: su parte del mes, repartida entre los dias, mientras dure.
// - Compra de material: cuenta en la parte de lo cobrado que no tiene ficha.
// - Cita completada sin cobro anotado: cuenta su precio de lista, marcada
//   como estimada. Medido el 05-12-2026: 99 salones completan citas y solo 52
//   anotan el cobro; quitarlas dejaria a la mitad de los salones en cero.
// ---------------------------------------------------------------------------

function padDatePart(value) {
    return String(value).padStart(2, '0');
}

function dateToKey(date) {
    return `${date.getFullYear()}-${padDatePart(date.getMonth() + 1)}-${padDatePart(date.getDate())}`;
}

function keyToDate(key) {
    const [year, month, day] = String(key || '').slice(0, 10).split('-').map(Number);
    if (!year || !month || !day) return null;
    return new Date(year, month - 1, day);
}

function addDaysToKey(key, days) {
    const date = keyToDate(key);
    date.setDate(date.getDate() + days);
    return dateToKey(date);
}

function getDaysInMonthOfKey(key) {
    const [year, month] = String(key).split('-').map(Number);
    return new Date(year, month, 0).getDate();
}

function getMonthBounds(key) {
    const month = String(key).slice(0, 7);
    return { from: `${month}-01`, to: `${month}-${padDatePart(getDaysInMonthOfKey(`${month}-01`))}` };
}

function getPreviousMonthKey(key) {
    const date = keyToDate(`${String(key).slice(0, 7)}-01`);
    date.setMonth(date.getMonth() - 1);
    return dateToKey(date).slice(0, 7);
}

function isMaterialPurchase(entry) {
    return normalizeFinanceText(entry?.category).includes('material');
}

// Cita completada en la agenda sin cobro anotado: se usa su precio de lista.
function isEstimatedIncome(entry) {
    return entry?.paymentMethod === 'Reserva completada';
}

// El cobro guarda el costo COMPLETO de su ficha (lo calcula tambien el
// servidor). Aqui se queda solo la parte directa (materiales y extras) segun
// las cuentas de ESA ficha. Sin ficha conocida, o ficha vieja sin desglose, se
// usa el costo guardado tal cual.
function getIncomeServiceCostMain(entry, sheetsById = new Map()) {
    const unitCost = toNumber(entry?.unitCostMain);
    if (unitCost <= 0) return 0;
    const totals = sheetsById.get(String(entry?.costSheetId || ''))?.totals;
    const total = toNumber(totals?.totalCostMain);
    if (!totals || total <= 0) return unitCost;
    if (totals.materialCostMain === undefined && totals.extraCostMain === undefined) return unitCost;
    const direct = toNumber(totals.materialCostMain) + toNumber(totals.extraCostMain);
    return unitCost * Math.min(direct / total, 1);
}

// Lo que un pago mensual o un equipo le toca a UN dia.
function getExpenseShareForDay(entry, dayKey, config) {
    const type = normalizeExpenseType(entry?.type);
    const entryKey = String(entry?.date || '').slice(0, 10);
    if (!keyToDate(entryKey)) return 0;
    const daysInMonth = getDaysInMonthOfKey(dayKey);

    if (type === 'fijo') {
        if (entryKey.slice(0, 7) !== dayKey.slice(0, 7)) return 0;
        return getHistoricalAmountMain(entry, config) / daysInMonth;
    }

    if (type === 'herramienta') {
        if (entryKey > dayKey) return 0;
        const elapsedMonths = getMonthsBetween(keyToDate(entryKey), keyToDate(dayKey));
        if (elapsedMonths >= Math.max(toNumber(entry.usefulLifeMonths), 1)) return 0;
        return getExpenseMonthlyDepreciation(entry, config) / daysInMonth;
    }

    return 0;
}

function sumBy(rows, getValue) {
    return rows.reduce((sum, row) => sum + getValue(row), 0);
}

// from y to son fechas 'AAAA-MM-DD', las dos incluidas.
function buildFinancePeriod(state, { from, to, label = '' } = {}) {
    const config = state?.config || {};
    const inPeriod = (entry) => {
        const key = String(entry?.date || '').slice(0, 10);
        return key >= from && key <= to;
    };
    const amountOf = (entry) => getHistoricalAmountMain(entry, config);

    const incomeEntries = (state?.incomeEntries || []).filter(inPeriod);
    const sheetsById = new Map((state?.costSheets || []).map((sheet) => [String(sheet.id), sheet]));

    const incomeTotal = sumBy(incomeEntries, amountOf);
    const tipTotal = sumBy(incomeEntries, (entry) => getHistoricalTipMain(entry, config));
    const estimatedEntries = incomeEntries.filter(isEstimatedIncome);
    const estimatedIncomeTotal = sumBy(estimatedEntries, amountOf);
    const serviceCostTotal = sumBy(incomeEntries, (entry) => getIncomeServiceCostMain(entry, sheetsById));
    const missingCostCount = incomeEntries.filter((entry) => !entry.costSheetId).length;
    // ponytail: reparto por importe, no por servicio. Si un dia hace falta mas
    // precision, el costo de material de los servicios sin ficha se podria
    // estimar con fichas de servicios parecidos.
    const noSheetShare = incomeTotal > 0
        ? sumBy(incomeEntries.filter((entry) => !entry.costSheetId), amountOf) / incomeTotal
        : 1;

    const dayKeys = [];
    for (let key = from; key <= to; key = addDaysToKey(key, 1)) dayKeys.push(key);

    const expenseRows = (state?.expenseEntries || []).map((entry) => {
        const type = normalizeExpenseType(entry.type);
        let impact = 0;
        if (isMaterialPurchase(entry)) {
            impact = inPeriod(entry) ? amountOf(entry) * noSheetShare : 0;
        } else if (type === 'cotidiano') {
            impact = inPeriod(entry) ? amountOf(entry) : 0;
        } else {
            impact = sumBy(dayKeys, (dayKey) => getExpenseShareForDay(entry, dayKey, config));
        }
        return { entry, type, impact, isMaterial: isMaterialPurchase(entry) };
    }).filter((row) => row.impact > 0);

    const expenseTotal = sumBy(expenseRows, (row) => row.impact);
    const materialPurchaseTotal = sumBy(expenseRows.filter((row) => row.isMaterial), (row) => row.impact);
    const cashExpenseEntries = (state?.expenseEntries || []).filter(inPeriod);
    const cashExpenseTotal = sumBy(cashExpenseEntries, amountOf);
    const profit = incomeTotal - serviceCostTotal - expenseTotal;

    return {
        label,
        from,
        to,
        incomeEntries,
        cashExpenseEntries,
        expenseRows,
        incomeTotal,
        tipTotal,
        estimatedIncomeTotal,
        estimatedCount: estimatedEntries.length,
        serviceCostTotal,
        expenseTotal,
        materialPurchaseTotal,
        noSheetShare,
        cashExpenseTotal,
        cashFlow: incomeTotal - cashExpenseTotal,
        profit,
        margin: incomeTotal > 0 ? (profit / incomeTotal) * 100 : 0,
        missingCostCount
    };
}

// Lo que deja cada servicio antes de los pagos mensuales: precio menos
// materiales y extras.
function buildServiceStats(period, state) {
    const services = state?.services || [];
    const sheetsById = new Map((state?.costSheets || []).map((sheet) => [String(sheet.id), sheet]));
    const rows = period.incomeEntries.reduce((acc, entry) => {
        const service = services.find((item) => String(item.id) === String(entry.serviceId));
        const name = service?.name || 'Ingreso sin servicio';
        const row = acc[name] || { name, count: 0, amount: 0, cost: 0, contribution: 0 };
        const amount = getHistoricalAmountMain(entry, state?.config || {});
        const cost = getIncomeServiceCostMain(entry, sheetsById);
        row.count += 1;
        row.amount += amount;
        row.cost += cost;
        row.contribution += amount - cost;
        acc[name] = row;
        return acc;
    }, {});
    return Object.values(rows).sort((a, b) => b.contribution - a.contribution);
}

// COMPARAR
// Este mes contra el anterior en los MISMOS dias (si hoy es dia 5, del 1 al 5
// de los dos meses). Es justo porque los pagos mensuales se reparten por dia.
// Un mes ya cerrado se compara entero con el anterior entero.
function buildComparacionMes(state, monthKey, todayKey = getTodayKey()) {
    const { from, to: finMes } = getMonthBounds(`${monthKey}-01`);
    const esMesActual = monthKey === todayKey.slice(0, 7);
    const dias = esMesActual ? Number(todayKey.slice(8, 10)) : getDaysInMonthOfKey(from);
    const anteriorKey = getPreviousMonthKey(from);
    const anterior = getMonthBounds(`${anteriorKey}-01`);
    const diasAnterior = Math.min(dias, getDaysInMonthOfKey(anterior.from));
    const actual = buildFinancePeriod(state, { from, to: esMesActual ? todayKey : finMes });
    const previo = buildFinancePeriod(state, {
        from: anterior.from,
        to: esMesActual ? `${anteriorKey}-${padDatePart(diasAnterior)}` : anterior.to
    });
    // Sin cobros el mes anterior no hay con que comparar: un % salido solo de
    // los pagos mensuales confunde mas que ayuda.
    const hayPrevio = previo.incomeEntries.length > 0;
    const cambio = (a, b) => (hayPrevio && b !== 0 ? ((a - b) / Math.abs(b)) * 100 : null);
    return {
        dias,
        mesAnterior: anteriorKey,
        actual,
        previo,
        cambioIngresos: cambio(actual.incomeTotal, previo.incomeTotal),
        cambioGanancia: cambio(actual.profit, previo.profit),
        cambioCobros: actual.incomeEntries.length - previo.incomeEntries.length
    };
}

// Cuanto deja cada servicio por hora de trabajo (precio menos materiales,
// dividido entre el tiempo que dura). Un servicio corto y barato puede dejar
// mas por hora que uno largo y caro.
function buildGananciaPorHora(period, state) {
    const duracionPorNombre = new Map((state?.services || []).map((service) => [service.name, toNumber(service.duration)]));
    return buildServiceStats(period, state)
        .map((row) => {
            const minutos = (duracionPorNombre.get(row.name) || 0) * row.count;
            return { ...row, minutos, porHora: minutos > 0 ? (row.contribution / minutos) * 60 : null };
        })
        .filter((row) => row.porHora !== null)
        .sort((a, b) => b.porHora - a.porHora);
}

const DIAS_SEMANA = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];

// Lo que entra cada dia de la semana, para saber que dias llenar.
function buildPorDiaSemana(period, state) {
    const filas = DIAS_SEMANA.map((dia) => ({ dia, cobros: 0, ingresos: 0 }));
    period.incomeEntries.forEach((entry) => {
        const fecha = keyToDate(entry.date);
        if (!fecha) return;
        const fila = filas[(fecha.getDay() + 6) % 7];
        fila.cobros += 1;
        fila.ingresos += getHistoricalAmountMain(entry, state?.config || {});
    });
    return filas;
}

// Cuantos servicios hacen falta al mes para cubrir los pagos mensuales y los
// equipos, con lo que deja de media cada servicio despues de materiales. La
// media sale de este mes; si aun no hay cobros, del mes pasado.
// Los pagos son los mismos que reparte la ficha: los de este mes y, si alguno
// del mes pasado aun no se anoto este mes, ese tambien. Antes solo contaban
// los ya anotados, y el dia 1 salia "ya cubriste" con la renta sin anotar.
function buildPuntoEquilibrio(state, todayKey = getTodayKey()) {
    const mes = buildFinancePeriod(state, getMonthBounds(todayKey));
    const fijos = Math.round(sumBy(
        gastosFijosParaRepartir(state?.expenseEntries || [], state?.config || {}, todayKey),
        (row) => row.amount
    ) * 100) / 100;
    const base = mes.incomeEntries.length
        ? mes
        : buildFinancePeriod(state, getMonthBounds(`${getPreviousMonthKey(todayKey)}-01`));
    const deja = base.incomeEntries.length ? (base.incomeTotal - base.serviceCostTotal) / base.incomeEntries.length : 0;
    if (fijos <= 0 || deja <= 0) return { fijos, deja, necesarios: null, hechos: mes.incomeEntries.length, faltan: null };
    const necesarios = Math.ceil(fijos / deja);
    return {
        fijos,
        deja,
        necesarios,
        hechos: mes.incomeEntries.length,
        faltan: Math.max(necesarios - mes.incomeEntries.length, 0)
    };
}

// PAGOS AL EQUIPO (opcional y apagado por defecto: muchas trabajan solas)
// Por profesional y periodo: citas atendidas, lo cobrado y lo que le toca.
// - comision: un % de lo cobrado, sin propinas (la propina es entera suya).
// - renta: la profesional paga al salon una renta fija por semana o por mes.
// - nada: solo se ensena lo que atendio.
// Quien atendio sale de la agenda (bookingId de la cita); los cobros anotados
// a mano no tienen profesional. Una cita de varios servicios cuenta una vez.
//
// Lo ya pagado: «Anotar el pago» guarda un gasto que empieza por
// prefijoPagoEquipo(nombre). Los de ese periodo se restan de lo que le toca,
// para que tocar el boton dos veces, o pagar la semana y luego el mes, no
// anote el mismo dinero dos veces. Si la duena borra el gasto, vuelve a deberse.
// La comision va de 0 a 100 %: con mas de 100 se le pagaria mas de lo cobrado.
function limitarPorcentajeComision(valor) {
    return Math.min(Math.max(toNumber(valor), 0), 100);
}

function prefijoPagoEquipo(nombre) {
    return `Pago a ${nombre} (`;
}

function buildPagosEquipo(state, equipo, ajustes = {}, { from, to } = {}) {
    const config = state?.config || {};
    const pagadoA = (nombre) => {
        const prefijo = normalizeFinanceText(prefijoPagoEquipo(nombre));
        return sumBy((state?.expenseEntries || []).filter((entry) => {
            const dia = String(entry.date || '').slice(0, 10);
            return dia >= from && dia <= to && normalizeFinanceText(entry.description).startsWith(prefijo);
        }), (entry) => getHistoricalAmountMain(entry, config));
    };
    const quienAtendio = new Map((equipo?.citas || []).map((cita) => [String(cita.id), String(cita.profesional_id)]));
    const filas = new Map((equipo?.profesionales || []).map((profesional) => [String(profesional.id), {
        id: String(profesional.id),
        nombre: profesional.nombre || 'Profesional',
        activo: profesional.activo !== false,
        citas: 0,
        cobrado: 0,
        propinas: 0
    }]));
    const contadas = new Set();

    (state?.incomeEntries || []).forEach((entry) => {
        const dia = String(entry.date || '').slice(0, 10);
        if (!entry.bookingId || dia < from || dia > to) return;
        const fila = filas.get(quienAtendio.get(String(entry.bookingId)));
        if (!fila) return;
        fila.cobrado += getHistoricalAmountMain(entry, config);
        fila.propinas += getHistoricalTipMain(entry, config);
        if (!contadas.has(String(entry.bookingId))) {
            contadas.add(String(entry.bookingId));
            fila.citas += 1;
        }
    });

    return Array.from(filas.values())
        .map((fila) => {
            const ajuste = ajustes[fila.id] || {};
            const modo = ['comision', 'renta'].includes(ajuste.modo) ? ajuste.modo : 'nada';
            const porcentaje = modo === 'comision' ? limitarPorcentajeComision(ajuste.porcentaje) : 0;
            const leToca = (fila.cobrado * porcentaje) / 100;
            const pagado = modo === 'comision' ? Math.round(pagadoA(fila.nombre) * 100) / 100 : 0;
            return {
                ...fila,
                modo,
                porcentaje,
                leToca,
                pagado,
                falta: Math.max(Math.round((leToca - pagado) * 100) / 100, 0),
                renta: modo === 'renta' ? toNumber(ajuste.renta) : 0,
                periodoRenta: ajuste.periodo === 'mes' ? 'mes' : 'semana'
            };
        })
        .filter((fila) => fila.activo || fila.citas > 0);
}

// CIERRE DE CAJA DEL DIA
// Lo que deberia haber en la gaveta al cerrar, moneda por moneda: lo cobrado
// ese dia en efectivo menos lo pagado ese dia. Las transferencias van aparte
// porque no estan en la gaveta. Las citas de la agenda no dicen como se pago:
// cuentan como efectivo, que es lo comun. Las propinas van aparte (son de
// quien atendio). Los gastos del dia se cuentan como pagados en efectivo.
function isTransferPayment(entry) {
    return normalizeFinanceText(entry?.paymentMethod).includes('transfer');
}

function buildCierreDeCaja(state, dayKey) {
    const mainCurrency = state?.config?.mainCurrency || 'CUP';
    const delDia = (entry) => String(entry?.date || '').slice(0, 10) === dayKey;
    const cobros = (state?.incomeEntries || []).filter(delDia);
    const gastos = (state?.expenseEntries || []).filter(delDia);
    const porMoneda = new Map();
    const fila = (moneda) => {
        if (!porMoneda.has(moneda)) {
            porMoneda.set(moneda, { moneda, efectivo: 0, transferencia: 0, estimado: 0, propinas: 0, salidas: 0 });
        }
        return porMoneda.get(moneda);
    };

    cobros.forEach((entry) => {
        const moneda = entry.currency || mainCurrency;
        const amount = toNumber(entry.amount);
        const row = fila(moneda);
        if (isTransferPayment(entry)) row.transferencia += amount;
        else row.efectivo += amount;
        if (isEstimatedIncome(entry)) row.estimado += amount;
        if (toNumber(entry.tipAmount) > 0) fila(entry.tipCurrency || moneda).propinas += toNumber(entry.tipAmount);
    });
    gastos.forEach((entry) => {
        fila(entry.currency || mainCurrency).salidas += toNumber(entry.amount);
    });

    const orden = (moneda) => (moneda === mainCurrency ? -1 : MONEDAS_CONOCIDAS.indexOf(moneda));
    const monedas = Array.from(porMoneda.values())
        .map((row) => ({ ...row, enCaja: row.efectivo - row.salidas }))
        .sort((a, b) => orden(a.moneda) - orden(b.moneda));

    return {
        dayKey,
        monedas,
        cobros: cobros.length,
        gastos: gastos.length,
        estimados: cobros.filter(isEstimatedIncome).length
    };
}

// Cuantos servicios hace el salon en un mes normal, para repartir los pagos
// mensuales en la ficha. Antes se usaba "lo que va de mes" tal cual: el dia 1
// salia 0 y el dia 5, con 20 cobros, la renta entera se repartia entre 20.
function estimarServiciosDelMes(incomeEntries = [], todayKey = getTodayKey()) {
    const month = todayKey.slice(0, 7);
    const previousMonth = getPreviousMonthKey(todayKey);
    const countIn = (key) => incomeEntries.filter((entry) => String(entry?.date || '').slice(0, 7) === key).length;
    const previousCount = countIn(previousMonth);
    const day = Number(todayKey.slice(8, 10)) || 1;
    const projected = Math.round((countIn(month) / day) * getDaysInMonthOfKey(todayKey));
    const best = Math.max(previousCount, projected);
    return best > 0 ? best : 30;
}

function fixedExpenseKey(entry) {
    return normalizeFinanceText(entry?.description || entry?.category || '');
}

// Pagos mensuales y equipos que la ficha puede repartir entre los servicios.
// Los del mes; si un pago del mes pasado aun no se anoto este mes, se usa el
// del mes pasado (si no, el dia 1 todo sale en cero).
function gastosFijosParaRepartir(expenseEntries = [], config = {}, todayKey = getTodayKey()) {
    const month = todayKey.slice(0, 7);
    const previousMonth = getPreviousMonthKey(todayKey);
    const fixed = expenseEntries.filter((entry) => normalizeExpenseType(entry.type) === 'fijo');
    const current = fixed.filter((entry) => String(entry.date || '').slice(0, 7) === month && String(entry.date) <= todayKey);
    const currentKeys = new Set(current.map(fixedExpenseKey));
    const carried = fixed.filter((entry) => (
        String(entry.date || '').slice(0, 7) === previousMonth && !currentKeys.has(fixedExpenseKey(entry))
    ));
    const mainCurrency = config.mainCurrency || 'CUP';

    const fixedRows = [...current, ...carried].map((entry) => ({
        id: entry.id,
        label: entry.description || entry.category || 'Gasto fijo',
        amount: getHistoricalAmountMain(entry, config),
        currency: mainCurrency,
        source: String(entry.date || '').slice(0, 7) === month ? 'Gasto fijo mensual' : 'Gasto fijo del mes pasado'
    }));

    const toolRows = expenseEntries
        .filter((entry) => normalizeExpenseType(entry.type) === 'herramienta')
        .map((entry) => ({
            id: entry.id,
            label: entry.description || entry.category || 'Equipo',
            amount: getExpenseImpact(entry, config, 'month', keyToDate(todayKey) || new Date()),
            currency: mainCurrency,
            source: 'Herramienta depreciada'
        }));

    return [...fixedRows, ...toolRows].filter((row) => row.amount > 0);
}

// Pagos mensuales del mes pasado que todavia no estan anotados este mes. Es
// lo que el panel ofrece anotar de un toque: medido el 05-12-2026, solo 18
// salones anotaron algun gasto en el mes.
function gastosFijosPendientesDelMes(expenseEntries = [], todayKey = getTodayKey()) {
    const month = todayKey.slice(0, 7);
    const previousMonth = getPreviousMonthKey(todayKey);
    const fixed = expenseEntries.filter((entry) => normalizeExpenseType(entry.type) === 'fijo');
    const currentKeys = new Set(
        fixed.filter((entry) => String(entry.date || '').slice(0, 7) === month).map(fixedExpenseKey)
    );
    const pending = new Map();
    fixed
        .filter((entry) => String(entry.date || '').slice(0, 7) === previousMonth)
        .sort((a, b) => String(a.date).localeCompare(String(b.date)))
        .forEach((entry) => {
            const key = fixedExpenseKey(entry);
            if (!key || currentKeys.has(key)) return;
            pending.set(key, {
                key,
                description: entry.description || '',
                category: entry.category || 'Otro fijo',
                amount: toNumber(entry.amount),
                currency: entry.currency || 'CUP'
            });
        });
    return [...pending.values()];
}

function isDateInMonth(dateKey, referenceDate = new Date()) {
    if (!dateKey) return false;
    const entryDate = new Date(`${dateKey}T00:00:00`);
    if (Number.isNaN(entryDate.getTime())) return false;
    return entryDate.getFullYear() === referenceDate.getFullYear()
        && entryDate.getMonth() === referenceDate.getMonth();
}

// Cobros que ya estaban registrados ANTES de que existiera la ficha de costo
// de su servicio, y que por eso se quedaron con costo 0 y "ganancia" igual a
// la venta entera.
//
// POR QUE HACE FALTA
// Medido el 13-09-2026 en produccion: de 2.922 cobros vivos, 2.696 (92,3%) no
// tienen ficha. En los 28 salones que SI se molestaron en crear fichas, solo
// el 10,7% de sus cobros automaticos las usa, porque casi siempre la ficha se
// crea despues de haber estado cobrando. Son 762 cobros recuperables en 21
// salones; al guardar UNA ficha la mediana es 4 cobros y el maximo 119.
//
// El emparejado NO se reimplementa aqui: se recibe el mismo constructor de
// snapshot que usa un cobro nuevo (buildIncomeFinancialSnapshot), para que un
// cobro recalculado quede identico a uno registrado hoy. Si algun dia cambia
// esa formula, cambia en los dos sitios a la vez porque es la misma.
//
// LA VIGENCIA HAY QUE RETRASARLA A PROPOSITO
// Una ficha nace vigente HOY, y el constructor de snapshot se niega -con
// razon- a aplicarle a un cobro de la semana pasada un costo que empieza hoy.
// Si no se tocara esa vigencia, esta funcion no encontraria NUNCA nada que
// recalcular. Comprobado en LAG Barberia el 13-09-2026: tres cobros del 8, 9 y
// 10 y una ficha guardada el 13 -> cero propuestas.
// Por eso se evalua con una copia de la ficha vigente desde "desde". Cuando la
// duena acepta, el store guarda tambien esa vigencia nueva, para que el dato
// quede coherente y no dependa de un calculo en memoria.
function planificarRecalculoDeCobros(state, opciones = {}) {
    const { sheet, desde, construirSnapshot } = opciones;
    if (typeof construirSnapshot !== 'function') return [];

    const serviceId = opciones.serviceId || sheet?.serviceId;
    const config = state?.config || {};

    // Sin fecha elegida se retrocede hasta el cobro mas viejo de ese servicio:
    // es lo que la duena espera de "aplicar a los anteriores". Si se dejara la
    // vigencia de hoy, el resultado seria siempre cero.
    const candidatos = (state?.incomeEntries || []).filter((entry) => (
        entry?.serviceId && (!serviceId || String(entry.serviceId) === String(serviceId))
    ));
    const masViejo = candidatos
        .map((entry) => String(entry.date || ''))
        .filter(Boolean)
        .sort()[0] || '';
    const desdeClave = desde ? String(desde) : masViejo;

    // La ficha objetivo se evalua como si ya estuviera vigente en "desde".
    const costSheets = (state?.costSheets || []).map((item) => (
        sheet && String(item.id) === String(sheet.id) && desdeClave
            ? { ...item, effectiveFrom: desdeClave }
            : item
    ));

    return (state?.incomeEntries || []).reduce((pendientes, entry) => {
        // Sin servicio no hay ficha posible: no hay nada que recalcular.
        if (!entry?.serviceId) return pendientes;
        if (serviceId && String(entry.serviceId) !== String(serviceId)) return pendientes;
        if (desdeClave && String(entry.date || '') < desdeClave) return pendientes;

        const recalculado = construirSnapshot(entry, costSheets, config);

        // Solo cuenta si de verdad cambia algo. Asi el boton nunca ofrece
        // "arreglar" cobros que ya estaban bien, ni se reescriben filas para
        // dejarlas igual (cada guardado gasta una peticion y sube la version).
        const cambiaFicha = String(recalculado.costSheetId || '') !== String(entry.costSheetId || '');
        const cambiaCosto = toNumber(recalculado.unitCostMain) !== toNumber(entry.unitCostMain);
        if (!cambiaFicha && !cambiaCosto) return pendientes;

        // Solo cobros SIN costo, como dice la pantalla. Un cobro que ya tenia
        // costo es la foto de ese dia: ponerle el costo de una ficha nueva
        // seria llevar precios de hoy a meses pasados (revision 04-12-2026).
        // Esto tambien cubre el caso de una ficha borrada: nunca se quita un
        // costo que ya estaba calculado.
        if (toNumber(entry.unitCostMain) > 0) return pendientes;

        pendientes.push(recalculado);
        return pendientes;
    }, []);
}

// Cuantos servicios te quedan de un material: los envases que tienes por lo
// que rinde cada uno. Es el numero que la duena necesita ("me queda para 3
// citas"), no los envases sueltos.
function serviciosQueQuedan(material) {
    const envases = toNumber(material?.stock);
    if (!(envases > 0)) return 0;
    return envases * Math.max(toNumber(material?.uses), 1);
}

// Por debajo de esto se avisa cuando la duena NO puso su propio aviso.
//
// De donde sale el 20, medido el 14-09-2026 sobre los 175 materiales con
// stock real en produccion: con 5 servicios solo avisarian 3 materiales (2%),
// o sea una alarma muda; con 20 avisan 20 (11%), que es una lista de compra
// creible. Es una sola constante a proposito: si se queda corta o larga, se
// cambia aqui y afecta al panel, al asistente y a la pantalla de materiales a
// la vez, porque los tres llaman a esta misma funcion.
const SERVICIOS_PARA_AVISAR = 20;

// Materiales por acabarse. Devuelve tambien cuantos servicios quedan para
// poder decirlo en pantalla en vez de un "stock bajo" que no dice nada.
//
// POR QUE NO BASTA CON EL AVISO MANUAL
// El campo "avisar cuando queden" existe desde siempre, pero medido en
// produccion solo lo tienen 13 materiales de 586, en 2 salones de 43. Nadie
// entra a configurarlo producto por producto. Si la duena lo puso, manda el
// suyo; si no, se deduce del propio material y avisa igual.
function materialesPorAcabarse(materiales) {
    return (Array.isArray(materiales) ? materiales : []).reduce((lista, material) => {
        if (!material || material.deletedAt) return lista;

        const envases = toNumber(material.stock);
        // Sin stock anotado no se puede afirmar nada: quien no lleva
        // inventario no tiene que recibir avisos falsos.
        if (!(envases > 0)) return lista;

        const quedan = serviciosQueQuedan(material);
        const umbralPropio = material.lowStockThreshold != null && material.lowStockThreshold !== ''
            ? toNumber(material.lowStockThreshold)
            : null;

        // El aviso que puso la duena esta en ENVASES, no en servicios: se
        // compara contra envases para no cambiarle el significado a los 13
        // materiales que ya lo tienen configurado.
        const avisa = umbralPropio != null
            ? envases <= umbralPropio
            : quedan < SERVICIOS_PARA_AVISAR;
        if (!avisa) return lista;

        lista.push({
            id: material.id,
            name: material.name,
            envases,
            serviciosQueQuedan: Math.floor(quedan),
            avisoPropio: umbralPropio != null
        });
        return lista;
    }, []).sort((a, b) => a.serviciosQueQuedan - b.serviciosQueQuedan);
}

// Revisa los datos reales del negocio y devuelve solo lo que de verdad
// distorsiona los calculos o falta para que el diagnostico sea confiable.
// No repite validateFinanceConfig como issue aparte: si la config esta mal,
// el gate de app.js ya bloquea toda la app antes de llegar aqui.
function auditFinanceState(state, referenceDate = new Date()) {
    const services = state.services || [];
    const materials = state.materials || [];
    const costSheets = state.costSheets || [];
    const incomeEntries = state.incomeEntries || [];
    const expenseEntries = state.expenseEntries || [];

    const issues = [];
    const addIssue = (issue) => issues.push({ view: null, actionLabel: 'Arreglar', ...issue });

    const hasRservasRomaExpenseThisMonth = expenseEntries.some((entry) => (
        isDateInMonth(entry.date, referenceDate)
        && normalizeFinanceText(entry.category) === normalizeFinanceText('RservasRoma')
    ));
    if (!hasRservasRomaExpenseThisMonth) {
        addIssue({
            id: 'missing_rservasroma_expense',
            title: 'No has anotado el gasto de RservasRoma este mes',
            description: 'Escribe el monto real de tu plan como gasto fijo. Cada negocio paga distinto, no lo copies de otro.',
            view: 'expenses',
            actionLabel: 'Anotar gasto'
        });
    }

    const zeroCostMaterials = materials.filter((material) => (
        toNumber(material.cost) <= 0 && toNumber(material.costPerUse) <= 0
    ));
    if (zeroCostMaterials.length > 0) {
        addIssue({
            id: 'materials_zero_cost',
            title: `${zeroCostMaterials.length} material(es) con costo en cero`,
            description: `${zeroCostMaterials.slice(0, 3).map((m) => m.name).join(', ')}${zeroCostMaterials.length > 3 ? '...' : ''}. Con costo en cero, cualquier ficha que los use muestra más ganancia de la real.`,
            view: 'materials',
            actionLabel: 'Revisar materiales'
        });
    }

    // Lo unico de esta lista que habla del NEGOCIO y no de "te falta
    // configurar algo". Va primero a proposito: que se te acabe el material a
    // mitad de una cita es mas urgente que una ficha sin calcular.
    const porAcabarse = materialesPorAcabarse(materials);
    if (porAcabarse.length > 0) {
        const primeros = porAcabarse.slice(0, 3)
            .map((m) => `${m.name} (para ${m.serviciosQueQuedan})`)
            .join(', ');
        addIssue({
            id: 'materials_low_stock',
            title: porAcabarse.length === 1
                ? 'Se te está acabando un producto'
                : `Se te están acabando ${porAcabarse.length} productos`,
            description: `${primeros}${porAcabarse.length > 3 ? '...' : ''}. Reponlos antes de quedarte a mitad de una cita.`,
            view: 'materials',
            actionLabel: 'Ver productos'
        });
    }

    const badTools = expenseEntries.filter((entry) => (
        normalizeExpenseType(entry.type) === 'herramienta' && toNumber(entry.usefulLifeMonths) <= 0
    ));
    if (badTools.length > 0) {
        addIssue({
            id: 'tools_missing_life',
            title: `${badTools.length} herramienta(s) sin vida útil`,
            description: `${badTools.slice(0, 3).map((t) => t.description || t.category).join(', ')}${badTools.length > 3 ? '...' : ''}. Sin ese dato, la app la deprecia toda de golpe el primer mes.`,
            view: 'expenses',
            actionLabel: 'Revisar gastos'
        });
    }

    const zeroPriceServices = services.filter((service) => service.active && toNumber(service.price) <= 0);
    if (zeroPriceServices.length > 0) {
        addIssue({
            id: 'services_zero_price',
            title: `${zeroPriceServices.length} servicio(s) activo(s) sin precio`,
            description: `${zeroPriceServices.slice(0, 3).map((s) => s.name).join(', ')}${zeroPriceServices.length > 3 ? '...' : ''}. No vas a poder anotar cobros de estos hasta ponerles precio.`,
            view: 'services',
            actionLabel: 'Poner precio'
        });
    }

    const costedServiceIds = new Set(costSheets.map((sheet) => String(sheet.serviceId)));
    const servicesWithoutCostSheet = services.filter((service) => (
        service.active && !costedServiceIds.has(String(service.id))
    ));
    if (servicesWithoutCostSheet.length > 0) {
        addIssue({
            id: 'services_without_cost_sheet',
            title: `${servicesWithoutCostSheet.length} servicio(s) sin calcular`,
            description: `${servicesWithoutCostSheet.slice(0, 3).map((s) => s.name).join(', ')}${servicesWithoutCostSheet.length > 3 ? '...' : ''}. No sabes cuánto te deja cada uno hasta que calcules su ficha de costo.`,
            view: 'costSheet',
            actionLabel: 'Calcular ficha'
        });
    }

    const uncostedIncomeThisMonth = incomeEntries.filter((entry) => (
        isDateInMonth(entry.date, referenceDate) && !entry.costSheetId
    ));
    if (uncostedIncomeThisMonth.length > 0) {
        addIssue({
            id: 'income_without_cost_sheet',
            title: `${uncostedIncomeThisMonth.length} cobro(s) de este mes sin ficha de costo`,
            description: 'La ganancia que ves puede ser menor a la real. Calcula la ficha del servicio y vuelve a entrar.',
            view: 'costSheet',
            actionLabel: 'Calcular ficha'
        });
    }

    return issues;
}

// HISTORIAL DE COBROS ------------------------------------------------------------------------------------
// Todos los cobros del negocio en una lista: los que llegan solos de las citas de RservasRoma
// (source 'reserva') y los que la duena anota a mano. Pura (sin pantalla) para poder probarla.
// Filtros: month = 'todo' o 'AAAA-MM'; origin = 'todos' | 'agenda' | 'manual'; query = texto libre.
// ponytail: la app carga los cobros de una vez (PostgREST corta en 1000 filas). El salon con mas tiene 462;
// si alguno se acerca a 1000 hay que paginar la carga en utils/supabase.js.
function getCobroOrigin(entry) {
    return entry && entry.source === 'reserva' ? 'agenda' : 'manual';
}

function buildCobrosHistory(entries, services, config, filters = {}) {
    const month = filters.month || 'todo';
    const origin = filters.origin || 'todos';
    const query = normalizeFinanceText(filters.query);
    const serviceName = new Map((services || []).map((service) => [String(service.id), service.name]));

    const all = (entries || []).filter((entry) => entry && entry.id);
    const months = [...new Set(all.map((entry) => String(entry.date || '').slice(0, 7)).filter((m) => /^\d{4}-\d{2}$/.test(m)))]
        .sort()
        .reverse();

    const rows = all
        .filter((entry) => month === 'todo' || String(entry.date || '').slice(0, 7) === month)
        .filter((entry) => origin === 'todos' || getCobroOrigin(entry) === origin)
        .map((entry) => ({
            id: entry.id,
            date: entry.date || '',
            client: entry.client || '',
            serviceName: serviceName.get(String(entry.serviceId)) || 'Sin servicio',
            paymentMethod: entry.paymentMethod || '',
            note: entry.note || '',
            amount: toNumber(entry.amount),
            currency: entry.currency || (config && config.mainCurrency) || 'CUP',
            tipAmount: toNumber(entry.tipAmount),
            tipCurrency: entry.tipCurrency || entry.currency || (config && config.mainCurrency) || 'CUP',
            amountMain: getHistoricalAmountMain(entry, config),
            tipMain: getHistoricalTipMain(entry, config),
            origin: getCobroOrigin(entry),
            missingCost: !entry.costSheetId
        }))
        .filter((row) => !query || normalizeFinanceText(`${row.client} ${row.serviceName} ${row.paymentMethod} ${row.note}`).includes(query))
        .sort((a, b) => String(b.date).localeCompare(String(a.date)) || String(b.id).localeCompare(String(a.id)));

    const serviceMain = rows.reduce((sum, row) => sum + row.amountMain, 0);
    const tipMain = rows.reduce((sum, row) => sum + row.tipMain, 0);

    return {
        rows,
        months,
        totals: { count: rows.length, serviceMain, tipMain, totalMain: serviceMain + tipMain }
    };
}

// CSV con UNA LINEA POR COBRO (el reporte del mes solo baja el resumen). BOM para que Excel respete los acentos.
function buildCobrosCsv(rows, mainCurrency) {
    const escape = (value) => `"${String(value ?? '').replace(/"/g, '""')}"`;
    const header = ['Fecha', 'Clienta', 'Servicio', 'Cobrado', 'Moneda', 'Propina', 'Moneda propina', `Total en ${mainCurrency}`, 'Forma de pago', 'Origen', 'Nota'];
    const lines = (rows || []).map((row) => [
        row.date,
        row.client,
        row.serviceName,
        row.amount.toFixed(2),
        row.currency,
        row.tipAmount > 0 ? row.tipAmount.toFixed(2) : '',
        row.tipAmount > 0 ? row.tipCurrency : '',
        (row.amountMain + row.tipMain).toFixed(2),
        row.paymentMethod,
        row.origin === 'agenda' ? 'Agenda' : 'Anotado a mano',
        row.note
    ]);
    return `﻿${[header, ...lines].map((line) => line.map(escape).join(',')).join('\r\n')}`;
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        SUPPORTED_CURRENCIES,
        MONEDAS_ANTERIORES,
        monedasParaElegir,
        EXPENSE_TYPES,
        EXPENSE_CATEGORIES,
        getTodayKey,
        getLocalDateKey,
        makeId,
        normalizeFinanceText,
        toNumber,
        getRateToMainCurrency,
        getTasaEnFecha,
        getTasasPorFecha,
        validarTasasPorFecha,
        recalcularDineroDeCobro,
        recalcularDineroDeGasto,
        planificarTasasPorFecha,
        idsConTasaPorFechaDesfasada,
        convertToMainCurrency,
        createMoneySnapshot,
        getHistoricalAmountMain,
        getHistoricalTipMain,
        getIncomeCollectedMain,
        getCobroOrigin,
        buildCobrosHistory,
        buildCobrosCsv,
        validateFinanceConfig,
        formatMoney,
        getExpenseTypeMeta,
        normalizeExpenseType,
        getExpenseCategories,
        getMonthsBetween,
        getExpenseMonthlyDepreciation,
        getExpenseImpact,
        getMaterialCostPerUse,
        getMaterialCostPerUseMain,
        calculateCostSheet,
        getMonthBounds,
        addDaysToKey,
        isMaterialPurchase,
        isEstimatedIncome,
        getIncomeServiceCostMain,
        buildFinancePeriod,
        buildServiceStats,
        buildCierreDeCaja,
        buildPagosEquipo,
        prefijoPagoEquipo,
        limitarPorcentajeComision,
        buildComparacionMes,
        buildGananciaPorHora,
        buildPorDiaSemana,
        buildPuntoEquilibrio,
        estimarServiciosDelMes,
        gastosFijosParaRepartir,
        gastosFijosPendientesDelMes,
        isDateInMonth,
        planificarRecalculoDeCobros,
        serviciosQueQuedan,
        materialesPorAcabarse,
        SERVICIOS_PARA_AVISAR,
        auditFinanceState
    };
}
