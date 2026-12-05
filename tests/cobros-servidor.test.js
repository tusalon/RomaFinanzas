// Las dos llamadas nuevas de la fase 0 (supabase/fase0-servidor.sql): usan el
// servidor con la sesion, y si el servidor aun no tiene la funcion siguen como
// antes. Ejecuta el codigo real de utils/supabase.js en un contexto falso.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Sin los retornos de carro de Windows: en una copia con saltos CRLF el corte de abajo no encontraba nada.
const fuente = fs.readFileSync(path.join(__dirname, '..', 'utils', 'supabase.js'), 'utf8').replace(/\r\n/g, '\n');

function cargar({ rpc, tabla, token = 'token-de-prueba' }) {
    const desde = fuente.indexOf('// Hora del cobro y moneda de cada cita');
    const inicioMonedas = fuente.indexOf('async function cargarMonedasCobroReal(');
    const hasta = fuente.indexOf('\n}\n', inicioMonedas) + 3;
    assert.ok(desde !== -1 && inicioMonedas > desde && hasta > inicioMonedas, 'no encontre el bloque en utils/supabase.js');

    const llamadas = [];
    const consulta = (nombre) => {
        const q = {
            select: () => q,
            eq: () => q,
            not: () => q,
            limit: async () => {
                llamadas.push(`tabla:${nombre}`);
                return tabla(nombre);
            }
        };
        return q;
    };
    const contexto = {
        Map,
        Promise,
        Array,
        String,
        Error,
        getRomaSessionToken: () => token,
        romaSupabase: {
            rpc: async (nombre, args) => {
                llamadas.push(`rpc:${nombre}`);
                return rpc(nombre, args);
            },
            from: (nombre) => consulta(nombre)
        }
    };
    vm.createContext(contexto);
    vm.runInContext(`${fuente.slice(desde, hasta)}\nthis.api = { cargarCobrosDeReservas, aplicarFichaACobrosEnServidor, fijarTasasPorFechaEnServidor };`, contexto);
    return { api: contexto.api, llamadas };
}

const sinFuncion = { data: null, error: { code: 'PGRST202', message: 'Could not find the function' } };

test('cobros de reservas: con la funcion del servidor no lee la tabla con la clave publica', async () => {
    const { api, llamadas } = cargar({
        rpc: () => ({
            data: { ok: true, cobros: [
                { id: 7, cobro_registrado_at: '2026-12-01T15:00:00Z', moneda_cobrada: 'USD' },
                { id: 8, cobro_registrado_at: null, moneda_cobrada: 'CUP' }
            ] },
            error: null
        }),
        tabla: () => { throw new Error('no deberia leer la tabla'); }
    });
    const { fechas, monedas } = await api.cargarCobrosDeReservas('negocio');
    assert.deepEqual([...fechas], [['7', '2026-12-01T15:00:00Z']]);
    assert.deepEqual([...monedas], [['7', 'USD'], ['8', 'CUP']]);
    assert.deepEqual(llamadas, ['rpc:cobros_de_reservas_roma_finanzas']);
});

test('cobros de reservas: si el servidor aun no tiene la funcion, lee como antes', async () => {
    const { api, llamadas } = cargar({
        rpc: () => sinFuncion,
        tabla: () => ({ data: [{ id: 9, cobro_registrado_at: '2026-12-02T10:00:00Z', moneda_cobrada: 'MLC' }], error: null })
    });
    const { fechas, monedas } = await api.cargarCobrosDeReservas('negocio');
    assert.equal(fechas.get('9'), '2026-12-02T10:00:00Z');
    assert.equal(monedas.get('9'), 'MLC');
    assert.deepEqual(llamadas.sort(), ['rpc:cobros_de_reservas_roma_finanzas', 'tabla:reservas', 'tabla:reservas']);
});

test('cobros de reservas: con la sesion rechazada tampoco se queda sin datos', async () => {
    const { api } = cargar({
        rpc: () => ({ data: { ok: false, motivo: 'sesion_vencida' }, error: null }),
        tabla: () => ({ data: [], error: null })
    });
    const { fechas, monedas } = await api.cargarCobrosDeReservas('negocio');
    assert.equal(fechas.size + monedas.size, 0);
});

test('aplicar ficha: devuelve lo que cambio el servidor, null sin la funcion y error si la rechaza', async () => {
    let r = cargar({
        rpc: (nombre, args) => {
            assert.deepEqual(args.p_ids, ['1', 'b']);
            return { data: { ok: true, cobros: [{ id: '1', unit_cost_main: 500, version: 2 }] }, error: null };
        },
        tabla: () => ({})
    });
    assert.deepEqual(await r.api.aplicarFichaACobrosEnServidor([1, 'b']), [{ id: '1', unit_cost_main: 500, version: 2 }]);

    r = cargar({ rpc: () => sinFuncion, tabla: () => ({}) });
    assert.equal(await r.api.aplicarFichaACobrosEnServidor(['1']), null);

    r = cargar({ rpc: () => ({ data: { ok: false, motivo: 'demasiadas_llamadas' }, error: null }), tabla: () => ({}) });
    await assert.rejects(r.api.aplicarFichaACobrosEnServidor(['1']), /demasiadas_llamadas/);

    r = cargar({ rpc: () => ({ data: null, error: { code: '57014', message: 'tiempo' } }), tabla: () => ({}) });
    await assert.rejects(r.api.aplicarFichaACobrosEnServidor(['1']));
});

test('tasas por fecha: manda tipo e ids, devuelve las filas, null sin la funcion', async () => {
    let r = cargar({
        rpc: (nombre, args) => {
            assert.equal(nombre, 'fijar_tasas_por_fecha_roma_finanzas');
            assert.equal(JSON.stringify(args), JSON.stringify({ p_token: 'token-de-prueba', p_tipo: 'income', p_ids: ['7'] }));
            return { data: { ok: true, filas: [{ id: '7', amount_main: 3500, version: 3 }] }, error: null };
        },
        tabla: () => ({})
    });
    assert.deepEqual(await r.api.fijarTasasPorFechaEnServidor('income', [7]), [{ id: '7', amount_main: 3500, version: 3 }]);

    r = cargar({ rpc: () => sinFuncion, tabla: () => ({}) });
    assert.equal(await r.api.fijarTasasPorFechaEnServidor('expense', ['1']), null);

    r = cargar({ rpc: () => ({ data: { ok: false, motivo: 'sesion_vencida' }, error: null }), tabla: () => ({}) });
    await assert.rejects(r.api.fijarTasasPorFechaEnServidor('income', ['1']), /sesion_vencida/);

    r = cargar({ rpc: () => ({ data: null, error: null }), tabla: () => ({}), token: '' });
    await assert.rejects(r.api.fijarTasasPorFechaEnServidor('income', ['1']), /Sin sesión/);
});
